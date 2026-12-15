// Dados de exemplo no mesmo formato que o app grava (Zustand persist: { state, version }).
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const IDS = {
  projetos: id(1),
  reuniao: id(2),
  lixeira: id(3),
  secreta: id(4),
  filhaSecreta: id(5),
  desenho: id(6),
  diario: id(7),
  notaDia: id(8),
  notaSecreta: id(9),
};

const T = Date.UTC(2026, 0, 1);

function doc(docId, title, extra = {}) {
  return {
    id: docId,
    title,
    parentId: null,
    isArchived: false,
    isPublished: false,
    isFavorite: false,
    createdAt: T,
    updatedAt: T,
    ...extra,
  };
}

const documents = {
  state: {
    docs: {
      [IDS.projetos]: doc(IDS.projetos, "Projetos", { icon: "📁", isFavorite: true, createdAt: T + 1, updatedAt: T + 10 }),
      [IDS.reuniao]: doc(IDS.reuniao, "Reunião de planejamento", {
        parentId: IDS.projetos,
        tagIds: ["tag-work"],
        createdAt: T + 2,
        updatedAt: T + 20,
      }),
      [IDS.lixeira]: doc(IDS.lixeira, "Rascunho apagado", { isArchived: true, createdAt: T + 3 }),
      [IDS.secreta]: doc(IDS.secreta, "Senhas do banco", { isLocked: true, tagIds: ["tag-work"], createdAt: T + 4 }),
      [IDS.filhaSecreta]: doc(IDS.filhaSecreta, "Subpágina da secreta", { parentId: IDS.secreta, createdAt: T + 5 }),
      [IDS.desenho]: doc(IDS.desenho, "Mapa mental", { kind: "canvas", createdAt: T + 6 }),
      [IDS.diario]: doc(IDS.diario, "Diário", { icon: "📔", createdAt: T + 7 }),
      [IDS.notaDia]: doc(IDS.notaDia, "15 de dezembro", { parentId: IDS.diario, createdAt: T + 8 }),
      [IDS.notaSecreta]: doc(IDS.notaSecreta, "16 de dezembro", { parentId: IDS.diario, isLocked: true, createdAt: T + 9 }),
    },
    folders: {
      "folder-1": { id: "folder-1", name: "Trabalho", parentId: null, docIds: [IDS.reuniao, IDS.secreta, IDS.lixeira], createdAt: T },
    },
    tags: {
      "tag-work": { id: "tag-work", name: "Trabalho", color: "blue", createdAt: T },
      "tag-ideia": { id: "tag-ideia", name: "Ideia", color: "green", createdAt: T },
    },
  },
  version: 0,
};

const planner = {
  state: {
    tasks: {
      t1: { id: "t1", title: "Enviar relatório", date: "2026-12-15", done: false, priority: 2, createdAt: T },
      t2: { id: "t2", title: "Comprar café", date: null, done: false, priority: 0, createdAt: T + 1 },
      t3: { id: "t3", title: "Revisar contrato", date: "2026-12-14", done: true, priority: 1, createdAt: T + 2, doneAt: T + 3 },
    },
    events: {
      e1: { id: "e1", title: "Reunião com equipe", date: "2026-12-15", start: 540, end: 600, allDay: false, color: "blue", createdAt: T },
      e2: { id: "e2", title: "Feriado", date: "2026-12-25", start: 0, end: 1440, allDay: true, color: "red", createdAt: T },
    },
    dailyNotes: { "2026-12-15": IDS.notaDia, "2026-12-16": IDS.notaSecreta },
    journalId: IDS.diario,
  },
  version: 0,
};

const blocks = (...items) => JSON.stringify(items);
const p = (text, extra = {}) => ({ id: "b", type: "paragraph", props: {}, content: [{ type: "text", text, styles: {} }], children: [], ...extra });

const pages = {
  [`page-${IDS.reuniao}`]: blocks(
    { id: "h", type: "heading", props: { level: 2 }, content: [{ type: "text", text: "Pauta", styles: {} }], children: [] },
    p("Discutir o orçamento de 2027", {
      children: [p("Detalhe aninhado sobre fornecedores")],
    }),
  ),
  [`page-${IDS.secreta}`]: blocks(p("conteúdo confidencial orçamento")),
  [`page-${IDS.filhaSecreta}`]: blocks(p("também confidencial")),
  [`page-${IDS.lixeira}`]: blocks(p("orçamento antigo na lixeira")),
  [`page-${IDS.notaDia}`]: blocks(p("Hoje foi produtivo")),
  [`page-${IDS.notaSecreta}`]: blocks(p("diário secreto")),
  [`canvas-${IDS.desenho}`]: JSON.stringify({
    type: "excalidraw",
    elements: [
      { type: "text", text: "Ideia central", isDeleted: false },
      { type: "rectangle" },
      { type: "text", text: "apagado", isDeleted: true },
    ],
  }),
};

function makeStore(overrides = {}) {
  const files = {
    "slash-documents": JSON.stringify(documents),
    "slash-planner": JSON.stringify(planner),
    "slash-settings": JSON.stringify({ state: { lockHash: "NUNCA-LER", lockSalt: "x" }, version: 0 }),
    ...pages,
    ...overrides,
  };
  const reads = [];
  return {
    files,
    reads,
    read: async (name) => {
      reads.push(name);
      return files[name] ?? null;
    },
  };
}

module.exports = { IDS, makeStore, documents, planner };
