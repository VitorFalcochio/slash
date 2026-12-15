// Extração de texto puro do conteúdo das páginas (Slash Connect).
//
// Páginas de texto: JSON do BlockNote (lista de blocos, ver editor.tsx → docToBlocks).
//   Bloco: { id, type, props, content, children }
//   content: InlineContent[] | { type: "tableContent", rows: [{ cells: [...] }] } | undefined
//   InlineContent: { type: "text", text } | { type: "link", href, content: InlineContent[] } | personalizado
// Páginas-canvas: JSON do Excalidraw ({ elements: [{ type: "text", text, isDeleted }] }).
//
// Tudo é tolerante a dados inesperados: o que não for reconhecido é ignorado, nunca lança erro.

/** Tipos de bloco que viram uma linha com prefixo no texto (ajuda a IA a entender a estrutura). */
const PREFIX = {
  bulletListItem: () => "- ",
  numberedListItem: () => "1. ",
  checkListItem: (props) => (props && props.checked ? "[x] " : "[ ] "),
  toggleListItem: () => "> ",
  quote: () => "> ",
  heading: (props) => "#".repeat(Math.min(Math.max(Number(props && props.level) || 1, 1), 6)) + " ",
};

/** Texto de uma lista de conteúdo inline (texto, links e conteúdo personalizado com `text`/`content`). */
function inlineText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  let out = "";
  for (const item of content) {
    if (!item || typeof item !== "object") continue;
    if (typeof item.text === "string") out += item.text;
    else if (Array.isArray(item.content)) out += inlineText(item.content);
    else if (typeof item.content === "string") out += item.content;
  }
  return out;
}

/** Texto de uma tabela do BlockNote: uma linha por linha da tabela, células separadas por " | ". */
function tableText(content) {
  const rows = Array.isArray(content.rows) ? content.rows : [];
  return rows
    .map((row) =>
      (Array.isArray(row && row.cells) ? row.cells : [])
        // Versões novas: { type: "tableCell", content: [...] }; antigas: a célula é a própria lista inline.
        .map((cell) => inlineText(cell && !Array.isArray(cell) && typeof cell === "object" ? cell.content : cell).trim())
        .join(" | "),
    )
    .filter((line) => line.replace(/[\s|]/g, "") !== "")
    .join("\n");
}

function blockLines(block, depth, lines) {
  if (!block || typeof block !== "object") return;
  const indent = "  ".repeat(depth);
  const content = block.content;
  let text = "";
  if (content && typeof content === "object" && !Array.isArray(content) && content.type === "tableContent") {
    text = tableText(content);
  } else {
    text = inlineText(content);
  }
  // Blocos de mídia não têm texto, mas a legenda/nome do arquivo ajuda na busca.
  if (!text && block.props && typeof block.props === "object") {
    const caption = typeof block.props.caption === "string" ? block.props.caption : "";
    const name = typeof block.props.name === "string" ? block.props.name : "";
    text = caption || name;
  }
  if (text.trim()) {
    const prefix = PREFIX[block.type] ? PREFIX[block.type](block.props) : "";
    const body = block.type === "codeBlock" ? text : text.trim();
    for (const [i, line] of body.split("\n").entries()) lines.push(indent + (i === 0 ? prefix : "") + line);
  }
  if (Array.isArray(block.children)) {
    for (const child of block.children) blockLines(child, depth + 1, lines);
  }
}

/** Texto puro dos blocos do BlockNote, percorrendo os filhos recursivamente. */
function blocksToText(blocks) {
  if (!Array.isArray(blocks)) return "";
  const lines = [];
  for (const block of blocks) blockLines(block, 0, lines);
  return lines.join("\n");
}

/** Texto dos elementos de texto (não apagados) de um desenho do Excalidraw. */
function excalidrawToText(scene) {
  const elements = scene && Array.isArray(scene.elements) ? scene.elements : [];
  return elements
    .filter((e) => e && e.type === "text" && !e.isDeleted && typeof e.text === "string" && e.text.trim())
    .map((e) => e.text.trim())
    .join("\n");
}

/** Lê o JSON salvo de uma página (string) e devolve o texto; JSON inválido vira "". */
function pageJsonToText(raw, kind = "page") {
  if (!raw) return "";
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return "";
  }
  return kind === "canvas" ? excalidrawToText(data) : blocksToText(data);
}

module.exports = { inlineText, blocksToText, excalidrawToText, pageJsonToText };
