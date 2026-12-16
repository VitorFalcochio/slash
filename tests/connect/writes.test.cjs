// Escrita nos serviços: validação no processo principal e comando enviado para a janela.
// A janela é simulada por `fakeApp`, que aplica os comandos nos "arquivos" como o app faria.
const test = require("node:test");
const assert = require("node:assert/strict");
const { createServices } = require("../../electron/connect/services.cjs");
const { blocksToText } = require("../../electron/connect/text-extract.cjs");
const { IDS, makeStore } = require("./fixtures.cjs");

function fakeApp(store) {
  const commands = [];
  let next = 100;
  const dispatch = async (command) => {
    commands.push(command);
    const data = JSON.parse(store.files["slash-documents"]);
    const docs = data.state.docs;
    if (command.op === "create") {
      const id = `00000000-0000-4000-8000-${String(next++).padStart(12, "0")}`;
      docs[id] = {
        id,
        title: command.title,
        parentId: command.parentId,
        icon: command.icon ?? undefined,
        tagIds: command.tagIds,
        isArchived: false,
        isPublished: false,
        isFavorite: false,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      if (command.content) store.files[`page-${id}`] = command.content;
      store.files["slash-documents"] = JSON.stringify(data);
      return { id };
    }
    if (command.op === "update") {
      Object.assign(docs[command.id], "title" in command && { title: command.title }, "icon" in command && { icon: command.icon ?? undefined });
      store.files["slash-documents"] = JSON.stringify(data);
      return { id: command.id };
    }
    const old = command.op === "append" && store.files[`page-${command.id}`] ? JSON.parse(store.files[`page-${command.id}`]) : [];
    store.files[`page-${command.id}`] = JSON.stringify([...old, ...JSON.parse(command.content)]);
    return { id: command.id };
  };
  return { dispatch, commands };
}

function setup({ allow = true } = {}) {
  const store = makeStore();
  const app = fakeApp(store);
  const services = createServices({ read: store.read, dispatch: app.dispatch, writesAllowed: () => allow });
  return { store, app, services };
}

test("escrita desligada: tudo recusado com 403 e nenhum comando enviado", async () => {
  const { app, services } = setup({ allow: false });
  for (const call of [
    () => services.createDocument({ title: "x" }),
    () => services.updateDocument(IDS.reuniao, { title: "x" }),
    () => services.appendToDocument(IDS.reuniao, { content: "x" }),
    () => services.replaceDocumentContent(IDS.reuniao, { content: "x" }),
  ]) {
    await assert.rejects(call(), { code: "write_disabled", status: 403 });
  }
  assert.equal(app.commands.length, 0);
});

test("sem dispatch (janela indisponível) também recusa", async () => {
  const store = makeStore();
  const services = createServices({ read: store.read, writesAllowed: () => true });
  await assert.rejects(services.createDocument({ title: "x" }), { code: "write_disabled" });
});

test("criar página com conteúdo em Markdown, dentro de outra, com ícone e etiqueta", async () => {
  const { app, services } = setup();
  const doc = await services.createDocument({
    title: "  Ideias\npara 2027 ",
    parentId: IDS.projetos,
    icon: "💡",
    tagIds: ["tag-ideia", "tag-ideia"],
    content: "# Lista\n- **app** novo\n- viagem",
  });
  assert.equal(doc.title, "Ideias para 2027");
  assert.equal(doc.icon, "💡");
  assert.deepEqual(doc.path, [{ id: IDS.projetos, title: "Projetos" }]);
  assert.deepEqual(doc.tags.map((t) => t.id), ["tag-ideia"]);
  assert.equal(doc.text, "# Lista\n- app novo\n- viagem");
  assert.deepEqual(app.commands[0].tagIds, ["tag-ideia"], "etiqueta repetida vira uma só");
  assert.equal(typeof app.commands[0].content, "string", "conteúdo vai como JSON de blocos");
});

test("criar página na raiz e sem conteúdo", async () => {
  const { app, services } = setup();
  const doc = await services.createDocument({ title: "Solta", parentId: "root" });
  assert.equal(doc.parentId, null);
  assert.equal(doc.text, "");
  assert.equal(app.commands[0].content, null);
});

test("criar: validações e páginas-pai escondidas", async () => {
  const { app, services } = setup();
  await assert.rejects(services.createDocument({}), { code: "invalid_argument" });
  await assert.rejects(services.createDocument({ title: "x".repeat(301) }), { code: "invalid_argument" });
  await assert.rejects(services.createDocument({ title: "x", icon: "<script>" }), { code: "invalid_argument" });
  await assert.rejects(services.createDocument({ title: "x", tagIds: "tag-ideia" }), { code: "invalid_argument" });
  await assert.rejects(services.createDocument({ title: "x", tagIds: ["nao-existe"] }), { code: "not_found" });
  await assert.rejects(services.createDocument({ title: "x", content: "a".repeat(256 * 1024 + 1) }), { code: "invalid_argument" });
  for (const parentId of [IDS.secreta, IDS.filhaSecreta, IDS.lixeira, "nao-existe"]) {
    await assert.rejects(services.createDocument({ title: "x", parentId }), { code: "not_found" }, parentId);
  }
  assert.equal(app.commands.length, 0, "nada chega na janela quando a validação falha");
});

test("renomear e trocar/remover ícone", async () => {
  const { services } = setup();
  assert.equal((await services.updateDocument(IDS.reuniao, { title: "Reunião semanal" })).title, "Reunião semanal");
  assert.equal((await services.updateDocument(IDS.reuniao, { icon: "📅" })).icon, "📅");
  assert.equal((await services.updateDocument(IDS.reuniao, { icon: "" })).icon, null);
  await assert.rejects(services.updateDocument(IDS.reuniao, {}), { code: "invalid_argument" });
});

test("acrescentar mantém o conteúdo atual e põe o novo no fim", async () => {
  const { services } = setup();
  const doc = await services.appendToDocument(IDS.reuniao, { content: "## Decisões\n- [x] aprovar orçamento" });
  assert.equal(
    doc.text,
    "## Pauta\nDiscutir o orçamento de 2027\n  Detalhe aninhado sobre fornecedores\n## Decisões\n[x] aprovar orçamento",
  );
  await assert.rejects(services.appendToDocument(IDS.reuniao, { content: "   " }), { code: "invalid_argument" });
});

test("substituir troca todo o conteúdo", async () => {
  const { store, services } = setup();
  const doc = await services.replaceDocumentContent(IDS.reuniao, { content: "Só isto" });
  assert.equal(doc.text, "Só isto");
  assert.equal(blocksToText(JSON.parse(store.files[`page-${IDS.reuniao}`])), "Só isto");
});

test("páginas escondidas e canvas não recebem escrita", async () => {
  const { app, services } = setup();
  for (const id of [IDS.secreta, IDS.filhaSecreta, IDS.lixeira, IDS.notaSecreta, "nao-existe"]) {
    await assert.rejects(services.updateDocument(id, { title: "x" }), { code: "not_found", status: 404 }, id);
    await assert.rejects(services.appendToDocument(id, { content: "x" }), { code: "not_found" }, id);
    await assert.rejects(services.replaceDocumentContent(id, { content: "x" }), { code: "not_found" }, id);
  }
  await assert.rejects(services.appendToDocument(IDS.desenho, { content: "x" }), { code: "unsupported", status: 409 });
  await assert.rejects(services.replaceDocumentContent(IDS.desenho, { content: "x" }), { code: "unsupported" });
  assert.equal(app.commands.length, 0);
});

test("não existe operação de apagar", () => {
  const { services } = setup();
  assert.ok(!Object.keys(services).some((name) => /delete|remove|archive/i.test(name)));
});
