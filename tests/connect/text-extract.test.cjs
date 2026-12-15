const test = require("node:test");
const assert = require("node:assert/strict");
const { blocksToText, excalidrawToText, pageJsonToText, inlineText } = require("../../electron/connect/text-extract.cjs");

test("texto simples, links e estilos", () => {
  const text = inlineText([
    { type: "text", text: "Olá ", styles: { bold: true } },
    { type: "link", href: "https://x", content: [{ type: "text", text: "mundo", styles: {} }] },
  ]);
  assert.equal(text, "Olá mundo");
});

test("blocos aninhados são percorridos recursivamente com recuo", () => {
  const text = blocksToText([
    { type: "heading", props: { level: 1 }, content: [{ type: "text", text: "Título" }], children: [] },
    {
      type: "bulletListItem",
      content: [{ type: "text", text: "Pai" }],
      children: [
        {
          type: "checkListItem",
          props: { checked: true },
          content: [{ type: "text", text: "Filho" }],
          children: [{ type: "paragraph", content: [{ type: "text", text: "Neto" }], children: [] }],
        },
      ],
    },
  ]);
  assert.equal(text, "# Título\n- Pai\n  [x] Filho\n    Neto");
});

test("tabelas (formato novo e antigo de célula)", () => {
  const text = blocksToText([
    {
      type: "table",
      content: {
        type: "tableContent",
        rows: [
          { cells: [{ type: "tableCell", content: [{ type: "text", text: "A" }] }, [{ type: "text", text: "B" }]] },
          { cells: [[], []] },
        ],
      },
      children: [],
    },
  ]);
  assert.equal(text, "A | B");
});

test("legenda de mídia, código e blocos vazios", () => {
  const text = blocksToText([
    { type: "image", props: { url: "slash-file://files/x.png", caption: "Foto do quadro" }, children: [] },
    { type: "paragraph", content: [], children: [] },
    { type: "codeBlock", props: {}, content: [{ type: "text", text: "a = 1\nb = 2" }], children: [] },
  ]);
  assert.equal(text, "Foto do quadro\na = 1\nb = 2");
});

test("dados inválidos não lançam erro", () => {
  assert.equal(blocksToText(null), "");
  assert.equal(blocksToText([null, 1, "x", { type: "paragraph", content: 5 }]), "");
  assert.equal(pageJsonToText("{quebrado"), "");
  assert.equal(pageJsonToText(null), "");
});

test("canvas: só elementos de texto não apagados", () => {
  const scene = { elements: [{ type: "text", text: "A" }, { type: "text", text: "B", isDeleted: true }, { type: "arrow" }] };
  assert.equal(excalidrawToText(scene), "A");
  assert.equal(pageJsonToText(JSON.stringify(scene), "canvas"), "A");
});
