// Converte Markdown (o que agentes de IA escrevem) em blocos do BlockNote, o formato das páginas.
//
// Suporta: parágrafos, títulos (# a ######), listas com marcadores,
// numeradas e de tarefas (- [ ] / - [x]), aninhamento por recuo (2 espaços ou tab), citações (>),
// blocos de código (```lang) e, dentro do texto, **negrito**, *itálico*, ~~riscado~~, `código` e [links](url).
// Linhas horizontais (---) viram divisor. Texto sem marcação vira parágrafos, então texto puro também funciona.
const crypto = require("node:crypto");

const block = (type, content, props = {}, children = []) => ({
  id: crypto.randomUUID(),
  type,
  props,
  content,
  children,
});

/**
 * Fechamento de **negrito** (ou __negrito__): o primeiro delimitador que deixa os * de dentro
 * equilibrados, para "**a *b***" ser negrito com itálico dentro (e não fechar cedo demais).
 */
function matchBold(rest) {
  const delim = rest.slice(0, 2);
  if ((delim !== "**" && delim !== "__") || /\s/.test(rest[2] || " ")) return null;
  for (let j = rest.indexOf(delim, 3); j !== -1; j = rest.indexOf(delim, j + 1)) {
    const inner = rest.slice(2, j);
    if (/\s$/.test(inner)) continue;
    const single = inner.split(delim).join("").split(delim[0]).length - 1;
    if (single % 2 === 0) return [rest.slice(0, j + 2), delim, inner];
  }
  return null;
}

/** Texto com estilos inline → lista de conteúdo do BlockNote. */
function parseInline(text, styles = {}) {
  const out = [];
  const push = (value, extra = {}) => {
    if (!value) return;
    const merged = { ...styles, ...extra };
    const last = out[out.length - 1];
    if (last && last.type === "text" && JSON.stringify(last.styles) === JSON.stringify(merged)) last.text += value;
    else out.push({ type: "text", text: value, styles: merged });
  };

  let i = 0;
  let plain = "";
  const flush = () => {
    push(plain);
    plain = "";
  };
  while (i < text.length) {
    const rest = text.slice(i);
    let m;
    if (rest[0] === "\\" && rest.length > 1 && /[\\`*_~[\]()#>-]/.test(rest[1])) {
      plain += rest[1];
      i += 2;
    } else if ((m = /^`([^`]+)`/.exec(rest))) {
      flush();
      push(m[1], { code: true });
      i += m[0].length;
    } else if ((m = /^\[([^\]]+)\]\(([^)\s]+)\)/.exec(rest)) && /^(https?:|mailto:)/i.test(m[2])) {
      flush();
      out.push({ type: "link", href: m[2], content: parseInline(m[1], styles) });
      i += m[0].length;
    } else if ((m = matchBold(rest))) {
      flush();
      for (const item of parseInline(m[2], { ...styles, bold: true })) out.push(item);
      i += m[0].length;
    } else if ((m = /^~~(?=\S)([\s\S]*?\S)~~/.exec(rest))) {
      flush();
      for (const item of parseInline(m[1], { ...styles, strike: true })) out.push(item);
      i += m[0].length;
    } else if ((m = /^(\*|_)(?=\S)([\s\S]*?\S)\1(?![*_])/.exec(rest)) && !(m[1] === "_" && /\w/.test(text[i - 1] || ""))) {
      flush();
      for (const item of parseInline(m[2], { ...styles, italic: true })) out.push(item);
      i += m[0].length;
    } else {
      plain += rest[0];
      i += 1;
    }
  }
  flush();
  return out;
}

const LIST = [
  [/^[-*+]\s+\[([ xX])\]\s+(.*)$/, (m) => ["checkListItem", m[2], { checked: m[1].toLowerCase() === "x" }]],
  [/^[-*+]\s+(.*)$/, (m) => ["bulletListItem", m[1], {}]],
  [/^\d+[.)]\s+(.*)$/, (m) => ["numberedListItem", m[1], {}]],
];

/** Recuo em níveis: tab = 1 nível, 2 espaços = 1 nível. */
function indentLevel(line) {
  const ws = /^[\t ]*/.exec(line)[0];
  let cols = 0;
  for (const c of ws) cols += c === "\t" ? 2 : 1;
  return Math.floor(cols / 2);
}

function markdownToBlocks(markdown) {
  const lines = String(markdown ?? "").replace(/\r\n?/g, "\n").split("\n");
  const blocks = [];
  // Pilha de itens de lista abertos, para aninhar pelo recuo.
  let stack = [];

  const add = (b, level = 0) => {
    while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
    const parent = stack[stack.length - 1];
    (parent ? parent.block.children : blocks).push(b);
    return b;
  };

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const line = raw.trim();

    if (!line) {
      stack = [];
      continue;
    }

    const fence = /^(`{3,}|~{3,})\s*([\w+#.-]*)\s*$/.exec(line);
    if (fence) {
      const body = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(fence[1])) body.push(lines[i++]);
      stack = [];
      blocks.push(block("codeBlock", [{ type: "text", text: body.join("\n"), styles: {} }], fence[2] ? { language: fence[2].toLowerCase() } : {}));
      continue;
    }

    if (/^([-*_])(\s*\1){2,}$/.test(line)) {
      stack = [];
      blocks.push(block("divider", undefined));
      continue;
    }

    const heading = /^(#{1,6})\s+(.*?)\s*#*$/.exec(line);
    if (heading) {
      stack = [];
      blocks.push(block("heading", parseInline(heading[2]), { level: heading[1].length }));
      continue;
    }

    const quote = /^>\s?(.*)$/.exec(line);
    if (quote) {
      stack = [];
      blocks.push(block("quote", parseInline(quote[1])));
      continue;
    }

    const level = indentLevel(raw);
    let listed = false;
    for (const [re, build] of LIST) {
      const m = re.exec(line);
      if (!m) continue;
      const [type, text, props] = build(m);
      const b = add(block(type, parseInline(text), props), level);
      stack.push({ level, block: b });
      listed = true;
      break;
    }
    if (listed) continue;

    // Linha comum com recuo dentro de uma lista: filho do item mais fundo com recuo menor ou igual.
    if (level > 0 && stack.length) {
      while (stack.length > 1 && stack[stack.length - 1].level > level) stack.pop();
      stack[stack.length - 1].block.children.push(block("paragraph", parseInline(line)));
    } else {
      stack = [];
      blocks.push(block("paragraph", parseInline(line)));
    }
  }
  return blocks;
}

module.exports = { markdownToBlocks, parseInline };
