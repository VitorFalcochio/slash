const test = require("node:test");
const assert = require("node:assert/strict");
const { createServices, ConnectError } = require("../../electron/connect/services.cjs");
const { IDS, makeStore } = require("./fixtures.cjs");

const HIDDEN = [IDS.lixeira, IDS.secreta, IDS.filhaSecreta, IDS.notaSecreta];

function setup(overrides) {
  const store = makeStore(overrides);
  return { store, services: createServices({ read: store.read }) };
}

test("workspace: árvore sem páginas arquivadas, protegidas e subpáginas de protegidas", async () => {
  const { services } = setup();
  const ws = await services.getWorkspace();
  const json = JSON.stringify(ws);
  for (const id of HIDDEN) assert.ok(!json.includes(id), `não deveria expor ${id}`);
  assert.ok(!json.includes("Senhas do banco"));
  assert.equal(ws.counts.documents, 5);
  assert.deepEqual(
    ws.tree.map((n) => n.title),
    ["Projetos", "Mapa mental", "Diário"],
  );
  assert.equal(ws.tree[0].children[0].title, "Reunião de planejamento");
  assert.deepEqual(ws.favorites, [{ id: IDS.projetos, title: "Projetos" }]);
  assert.equal(ws.journalId, IDS.diario);
  // Pasta só mostra atalhos para páginas visíveis.
  assert.deepEqual(ws.folders[0].docIds, [IDS.reuniao]);
  // Contagem de etiqueta ignora a página protegida.
  assert.equal(ws.tags.find((t) => t.id === "tag-work").documentCount, 1);
});

test("nunca lê as configurações (hash da senha mestra)", async () => {
  const { store, services } = setup();
  await services.getWorkspace();
  await services.search("a");
  await services.listTasks();
  assert.ok(!store.reads.includes("slash-settings"));
});

test("listDocuments: filtros e paginação", async () => {
  const { services } = setup();
  const all = await services.listDocuments();
  assert.equal(all.total, 5);
  assert.equal(all.items[0].id, IDS.reuniao, "mais recente primeiro");

  assert.deepEqual((await services.listDocuments({ tagId: "tag-work" })).items.map((d) => d.id), [IDS.reuniao]);
  assert.deepEqual((await services.listDocuments({ folderId: "folder-1" })).items.map((d) => d.id), [IDS.reuniao]);
  assert.deepEqual((await services.listDocuments({ parentId: IDS.diario })).items.map((d) => d.id), [IDS.notaDia]);
  assert.equal((await services.listDocuments({ parentId: "root" })).total, 3);
  assert.equal((await services.listDocuments({ favorite: true })).total, 1);

  const page = await services.listDocuments({ limit: 2, offset: 1 });
  assert.equal(page.items.length, 2);
  assert.equal(page.offset, 1);
  assert.equal((await services.listDocuments({ limit: 10_000 })).limit, 200);

  await assert.rejects(services.listDocuments({ folderId: "nope" }), { code: "not_found" });
  await assert.rejects(services.listDocuments({ updatedSince: "ontem" }), { code: "invalid_argument" });
});

test("getDocument: texto, caminho, etiquetas e pastas", async () => {
  const { services } = setup();
  const doc = await services.getDocument(IDS.reuniao);
  assert.equal(doc.title, "Reunião de planejamento");
  assert.deepEqual(doc.path, [{ id: IDS.projetos, title: "Projetos" }]);
  assert.deepEqual(doc.tags, [{ id: "tag-work", name: "Trabalho", color: "blue" }]);
  assert.deepEqual(doc.folders, [{ id: "folder-1", name: "Trabalho" }]);
  assert.equal(doc.text, "## Pauta\nDiscutir o orçamento de 2027\n  Detalhe aninhado sobre fornecedores");

  const noText = await services.getDocument(IDS.reuniao, { includeText: false });
  assert.equal(noText.text, undefined);

  const canvas = await services.getDocument(IDS.desenho);
  assert.equal(canvas.kind, "canvas");
  assert.equal(canvas.text, "Ideia central");

  const parent = await services.getDocument(IDS.diario, { includeText: false });
  assert.deepEqual(parent.children.map((c) => c.id), [IDS.notaDia], "subpágina protegida não aparece");
});

test("getDocument: páginas escondidas respondem como inexistentes", async () => {
  const { services } = setup();
  for (const id of [...HIDDEN, "nao-existe"]) {
    await assert.rejects(services.getDocument(id), (error) => error instanceof ConnectError && error.status === 404);
  }
});

test("search: título, conteúdo, etiqueta, acentos; nunca páginas escondidas", async () => {
  const { services } = setup();
  const r = await services.search("orcamento");
  assert.deepEqual(r.items.map((d) => d.id), [IDS.reuniao]);
  assert.match(r.items[0].snippet, /orçamento de 2027/);

  assert.equal((await services.search("REUNIAO")).items[0].id, IDS.reuniao);
  assert.equal((await services.search("fornecedores")).total, 1, "conteúdo aninhado é indexado");
  assert.equal((await services.search("ideia central")).items[0].id, IDS.desenho);
  assert.equal((await services.search("trabalho")).items[0].id, IDS.reuniao, "busca pelo nome da etiqueta");
  assert.equal((await services.search("confidencial")).total, 0);
  assert.equal((await services.search("secreto")).total, 0);
  assert.equal((await services.search("orçamento inexistente")).total, 0, "todas as palavras precisam aparecer");
  await assert.rejects(services.search("   "), { code: "invalid_argument" });
});

test("search: título pesa mais que conteúdo", async () => {
  const { services } = setup();
  const r = await services.search("planejamento");
  assert.equal(r.items[0].id, IDS.reuniao);
  assert.ok(r.items[0].score >= 10);
});

test("listTasks: status, data, intervalo e caixa de entrada", async () => {
  const { services } = setup();
  const all = await services.listTasks();
  assert.equal(all.total, 3);
  assert.equal(all.items.at(-1).id, "t3", "concluídas por último");
  assert.deepEqual((await services.listTasks({ status: "open" })).items.map((t) => t.id), ["t1", "t2"]);
  assert.deepEqual((await services.listTasks({ status: "done" })).items.map((t) => t.id), ["t3"]);
  assert.deepEqual((await services.listTasks({ date: "2026-12-15" })).items.map((t) => t.id), ["t1"]);
  assert.deepEqual((await services.listTasks({ inbox: true })).items.map((t) => t.id), ["t2"]);
  assert.deepEqual((await services.listTasks({ from: "2026-12-14", to: "2026-12-14" })).items.map((t) => t.id), ["t3"]);
  await assert.rejects(services.listTasks({ status: "x" }), { code: "invalid_argument" });
  await assert.rejects(services.listTasks({ date: "15/12/2026" }), { code: "invalid_argument" });
});

test("listEvents: intervalo e horários formatados", async () => {
  const { services } = setup();
  const r = await services.listEvents({ from: "2026-12-01", to: "2026-12-20" });
  assert.equal(r.total, 1);
  assert.deepEqual(
    { start: r.items[0].start, end: r.items[0].end, allDay: r.items[0].allDay },
    { start: "09:00", end: "10:00", allDay: false },
  );
  const holiday = (await services.listEvents({ from: "2026-12-25" })).items[0];
  assert.equal(holiday.start, null);
  await assert.rejects(services.listEvents({ from: "2026-12-20", to: "2026-12-01" }), { code: "invalid_argument" });
});

test("getJournal: só notas visíveis, texto opcional", async () => {
  const { services } = setup();
  const r = await services.getJournal({ includeText: true });
  assert.equal(r.total, 1);
  assert.deepEqual(r.items[0], {
    date: "2026-12-15",
    documentId: IDS.notaDia,
    title: "15 de dezembro",
    updatedAt: r.items[0].updatedAt,
    text: "Hoje foi produtivo",
  });
  assert.equal((await services.getJournal()).items[0].text, undefined);
});

test("diário inteiro escondido quando a página Diário é protegida", async () => {
  const { documents } = require("./fixtures.cjs");
  const data = structuredClone(documents);
  data.state.docs[IDS.diario].isLocked = true;
  const { services } = setup({ "slash-documents": JSON.stringify(data) });
  assert.equal((await services.getJournal()).total, 0);
  assert.equal((await services.getWorkspace()).journalId, null);
});

test("dados vazios e conteúdo legado dentro de slash-documents", async () => {
  const empty = createServices({ read: async () => null });
  assert.equal((await empty.getWorkspace()).counts.documents, 0);
  assert.equal((await empty.listTasks()).total, 0);

  const { documents } = require("./fixtures.cjs");
  const data = structuredClone(documents);
  data.state.docs[IDS.projetos].content = JSON.stringify([{ type: "paragraph", content: [{ type: "text", text: "legado" }] }]);
  const { services } = setup({ "slash-documents": JSON.stringify(data) });
  assert.equal((await services.getDocument(IDS.projetos)).text, "legado");
});

test("JSON corrompido vira erro 503, sem detalhes", async () => {
  const { services } = setup({ "slash-documents": "{quebrado" });
  await assert.rejects(services.getWorkspace(), { code: "data_unavailable", status: 503 });
});

test("cache de texto acompanha mudanças no arquivo", async () => {
  const { store, services } = setup();
  assert.equal((await services.search("novidade")).total, 0);
  store.files[`page-${IDS.projetos}`] = JSON.stringify([{ type: "paragraph", content: [{ type: "text", text: "novidade" }] }]);
  assert.equal((await services.search("novidade")).total, 1);
});
