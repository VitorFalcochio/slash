const test = require("node:test");
const assert = require("node:assert/strict");
const { markdownToBlocks, parseInline } = require("../../electron/connect/markdown.cjs");
const { blocksToText } = require("../../electron/connect/text-extract.cjs");

const strip = (blocks) =>
  blocks.map(({ type, props, content, children }) => ({
    type,
    props,
    content,
    ...(children.length && { children: strip(children) }),
  }));

test("estilos inline: negrito, itálico, riscado, código e links", () => {
  assert.deepEqual(parseInline("a **b** *c* ~~d~~ `e` [f](https://x.com)"), [
    { type: "text", text: "a ", styles: {} },
    { type: "text", text: "b", styles: { bold: true } },
    { type: "text", text: " ", styles: {} },
    { type: "text", text: "c", styles: { italic: true } },
    { type: "text", text: " ", styles: {} },
    { type: "text", text: "d", styles: { strike: true } },
    { type: "text", text: " ", styles: {} },
    { type: "text", text: "e", styles: { code: true } },
    { type: "text", text: " ", styles: {} },
    { type: "link", href: "https://x.com", content: [{ type: "text", text: "f", styles: {} }] },
  ]);
});

test("estilos aninhados, escape e sublinhado dentro de palavras", () => {
  assert.deepEqual(parseInline("**negrito *e itálico***"), [
    { type: "text", text: "negrito ", styles: { bold: true } },
    { type: "text", text: "e itálico", styles: { bold: true, italic: true } },
  ]);
  assert.deepEqual(parseInline("\\*literal\\* nome_de_arquivo_x"), [
    { type: "text", text: "*literal* nome_de_arquivo_x", styles: {} },
  ]);
});

test("links só com http(s) ou mailto (nada de javascript:)", () => {
  const out = parseInline("[x](javascript:alert(1))");
  assert.ok(out.every((i) => i.type === "text"));
});

test("blocos: títulos, listas, tarefas, citação, divisor e código", () => {
  const blocks = strip(
    markdownToBlocks("# Um\n#### Quatro\n\n- a\n- [x] feito\n- [ ] fazer\n1. primeiro\n> citação\n---\n```JS\nconst a = 1;\n\n```\ntexto"),
  );
  assert.deepEqual(
    blocks.map((b) => [b.type, b.props]),
    [
      ["heading", { level: 1 }],
      ["heading", { level: 4 }],
      ["bulletListItem", {}],
      ["checkListItem", { checked: true }],
      ["checkListItem", { checked: false }],
      ["numberedListItem", {}],
      ["quote", {}],
      ["divider", {}],
      ["codeBlock", { language: "js" }],
      ["paragraph", {}],
    ],
  );
  assert.equal(blocks[8].content[0].text, "const a = 1;\n");
});

test("listas aninhadas pelo recuo (2 espaços ou tab) e texto de continuação", () => {
  const blocks = markdownToBlocks("- pai\n  - filho\n\t\t- neto\n    continuação do neto\n- irmão");
  assert.equal(blocksToText(blocks), "- pai\n  - filho\n    - neto\n      continuação do neto\n- irmão");
});

test("texto puro vira parágrafos e linhas em branco são ignoradas", () => {
  const blocks = markdownToBlocks("linha 1\r\n\r\nlinha 2\n");
  assert.deepEqual(blocks.map((b) => [b.type, b.content[0].text]), [
    ["paragraph", "linha 1"],
    ["paragraph", "linha 2"],
  ]);
  assert.deepEqual(markdownToBlocks(""), []);
});

test("todo bloco tem id único e formato aceito pelo BlockNote", () => {
  const blocks = markdownToBlocks("a\n- b\n  - c");
  const ids = new Set();
  const walk = (list) =>
    list.forEach((b) => {
      assert.match(b.id, /^[0-9a-f-]{36}$/);
      assert.ok(!ids.has(b.id));
      ids.add(b.id);
      assert.ok(Array.isArray(b.children));
      assert.equal(typeof b.props, "object");
      walk(b.children);
    });
  walk(blocks);
  assert.equal(ids.size, 3);
});
