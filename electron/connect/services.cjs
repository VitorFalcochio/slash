// Camada de serviços do Slash Connect: leitura dos dados do Slash e escrita controlada de páginas.
//
// Usada pela API HTTP e pela camada MCP (as duas chamam exatamente estas funções).
// Os serviços nunca gravam arquivos: a leitura usa `read`, e a escrita valida o pedido e manda um
// comando (`dispatch`) para a janela do app, que aplica pelos mesmos stores da interface. Assim o
// estado em memória do app e os arquivos nunca ficam em conflito.
//
// Visibilidade (vale para listagens, busca, índice e leitura direta):
//   - páginas arquivadas (lixeira) ficam de fora;
//   - páginas protegidas por senha ficam de fora, e as subpáginas delas também (não dá para
//     mostrar uma subpágina sem revelar onde ela está);
//   - uma página escondida responde "não encontrada", igual a um id que não existe.
// As configurações (slash-settings, que guardam o hash da senha mestra) nunca são lidas.
//
// Escrita (só com "Permitir escrita" ligado): criar página, renomear/trocar ícone, acrescentar ao fim
// e substituir o conteúdo. Nunca apaga páginas e nunca mexe em páginas escondidas ou em páginas-canvas.
const { pageJsonToText } = require("./text-extract.cjs");
const { markdownToBlocks } = require("./markdown.cjs");

class ConnectError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_LIMIT = 200;
const MAX_TITLE = 300;
const MAX_CONTENT = 256 * 1024;

/** Remove acentos e caixa, para "reuniao" achar "Reunião". */
function normalize(text) {
  return String(text ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();
}

function parseStore(raw) {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && parsed.state && typeof parsed.state === "object" ? parsed.state : {};
  } catch {
    throw new ConnectError("data_unavailable", "Não foi possível ler os dados do Slash", 503);
  }
}

const asRecord = (value) => (value && typeof value === "object" && !Array.isArray(value) ? value : {});

function clampLimit(value, fallback = 50) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(Math.floor(n), MAX_LIMIT);
}

function clampOffset(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function checkDate(value, name) {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || !DATE_RE.test(value)) {
    throw new ConnectError("invalid_argument", `"${name}" deve estar no formato AAAA-MM-DD`);
  }
  return value;
}

const docTitle = (title) => (typeof title === "string" && title.trim()) || "Sem título";

function checkTitle(title, required) {
  if (title === undefined && !required) return undefined;
  if (typeof title !== "string") throw new ConnectError("invalid_argument", '"title" deve ser texto');
  const value = title.replace(/[\r\n]+/g, " ").trim();
  if (value.length > MAX_TITLE) throw new ConnectError("invalid_argument", `"title" pode ter até ${MAX_TITLE} caracteres`);
  return value;
}

function checkIcon(icon) {
  if (icon === undefined) return undefined;
  if (icon === null || icon === "") return null;
  // Ícone é um emoji (um "caractere" visual, que pode ter vários pontos de código).
  if (typeof icon !== "string" || [...icon].length > 8 || /[\s<>]/.test(icon)) {
    throw new ConnectError("invalid_argument", '"icon" deve ser um emoji');
  }
  return icon;
}

function checkContent(content, required) {
  if (content === undefined && !required) return undefined;
  if (typeof content !== "string") throw new ConnectError("invalid_argument", '"content" deve ser texto (Markdown)');
  if (Buffer.byteLength(content, "utf8") > MAX_CONTENT) {
    throw new ConnectError("invalid_argument", `"content" pode ter até ${MAX_CONTENT / 1024} KB`);
  }
  return content;
}

/**
 * Cria os serviços.
 * @param {{
 *   read: (name: string) => Promise<string | null>,
 *   dispatch?: (command: object) => Promise<any>,
 *   writesAllowed?: () => boolean,
 * }} deps
 *   `read` recebe os mesmos nomes do armazenamento do app ("slash-documents", "slash-planner",
 *   "page-<uuid>", "canvas-<uuid>") e devolve o texto salvo (ou null).
 *   `dispatch` envia um comando de escrita para a janela do app e devolve a resposta dela.
 *   `writesAllowed` diz se a escrita está liberada nas Configurações.
 */
function createServices({ read, dispatch, writesAllowed = () => false }) {
  if (typeof read !== "function") throw new Error("createServices precisa de uma função read");

  // Cache do texto extraído: só refaz a extração quando o arquivo mudou.
  const textCache = new Map();

  async function loadDocuments() {
    const state = parseStore(await read("slash-documents"));
    return { docs: asRecord(state.docs), folders: asRecord(state.folders), tags: asRecord(state.tags) };
  }

  async function loadPlanner() {
    const state = parseStore(await read("slash-planner"));
    return {
      events: asRecord(state.events),
      tasks: asRecord(state.tasks),
      dailyNotes: asRecord(state.dailyNotes),
      journalId: typeof state.journalId === "string" ? state.journalId : null,
    };
  }

  /** Ids das páginas que podem ser expostas (ver regras no topo do arquivo). */
  function visibleIds(docs) {
    const memo = new Map();
    const visible = (id, seen = new Set()) => {
      if (memo.has(id)) return memo.get(id);
      const doc = docs[id];
      let ok = Boolean(doc) && !doc.isArchived && !doc.isLocked;
      if (ok && doc.parentId && docs[doc.parentId]) {
        // Ciclo nos dados (não deveria existir): por segurança, esconde.
        if (seen.has(id)) ok = false;
        else ok = visible(doc.parentId, new Set(seen).add(id));
      }
      memo.set(id, ok);
      return ok;
    };
    return new Set(Object.keys(docs).filter((id) => visible(id)));
  }

  async function snapshot() {
    const data = await loadDocuments();
    return { ...data, visible: visibleIds(data.docs) };
  }

  function tagSummary(tag) {
    return { id: tag.id, name: tag.name, color: tag.color };
  }

  function docSummary(doc, ctx) {
    const parentId = doc.parentId && ctx.visible.has(doc.parentId) ? doc.parentId : null;
    return {
      id: doc.id,
      title: docTitle(doc.title),
      icon: doc.icon ?? null,
      kind: doc.kind === "canvas" ? "canvas" : "page",
      parentId,
      tags: (Array.isArray(doc.tagIds) ? doc.tagIds : []).map((id) => ctx.tags[id]).filter(Boolean).map(tagSummary),
      isFavorite: Boolean(doc.isFavorite),
      createdAt: new Date(doc.createdAt || 0).toISOString(),
      updatedAt: new Date(doc.updatedAt || 0).toISOString(),
    };
  }

  /** Caminho da raiz até a página (só ancestrais visíveis, que são todos quando a página é visível). */
  function breadcrumb(doc, ctx) {
    const path = [];
    const seen = new Set([doc.id]);
    let parent = doc.parentId ? ctx.docs[doc.parentId] : null;
    while (parent && ctx.visible.has(parent.id) && !seen.has(parent.id)) {
      seen.add(parent.id);
      path.unshift({ id: parent.id, title: docTitle(parent.title) });
      parent = parent.parentId ? ctx.docs[parent.parentId] : null;
    }
    return path;
  }

  /** Texto da página. Páginas-canvas juntam o texto do desenho e o texto guardado da página. */
  async function docText(doc) {
    const pageRaw = (await read(`page-${doc.id}`)) ?? (typeof doc.content === "string" ? doc.content : null);
    const canvasRaw = doc.kind === "canvas" ? await read(`canvas-${doc.id}`) : null;
    const cached = textCache.get(doc.id);
    if (cached && cached.pageRaw === pageRaw && cached.canvasRaw === canvasRaw) return cached.text;
    const text = [canvasRaw ? pageJsonToText(canvasRaw, "canvas") : "", pageJsonToText(pageRaw, "page")]
      .filter(Boolean)
      .join("\n\n");
    textCache.set(doc.id, { pageRaw, canvasRaw, text });
    return text;
  }

  function folderOf(ctx, docId) {
    return Object.values(ctx.folders)
      .filter((f) => Array.isArray(f.docIds) && f.docIds.includes(docId))
      .map((f) => ({ id: f.id, name: f.name }));
  }

  function sortedVisible(ctx) {
    return [...ctx.visible].map((id) => ctx.docs[id]).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  }

  // ---------- Workspace ----------

  async function getWorkspace() {
    const ctx = await snapshot();
    const planner = await loadPlanner();
    const docs = sortedVisible(ctx);
    const byParent = new Map();
    for (const doc of docs) {
      const parent = doc.parentId && ctx.visible.has(doc.parentId) ? doc.parentId : null;
      if (!byParent.has(parent)) byParent.set(parent, []);
      byParent.get(parent).push(doc);
    }
    const tree = (parent) =>
      (byParent.get(parent) || []).map((doc) => ({
        id: doc.id,
        title: docTitle(doc.title),
        icon: doc.icon ?? null,
        kind: doc.kind === "canvas" ? "canvas" : "page",
        children: tree(doc.id),
      }));
    return {
      counts: {
        documents: docs.length,
        folders: Object.keys(ctx.folders).length,
        tags: Object.keys(ctx.tags).length,
        tasks: Object.keys(planner.tasks).length,
        events: Object.keys(planner.events).length,
      },
      journalId: planner.journalId && ctx.visible.has(planner.journalId) ? planner.journalId : null,
      favorites: docs.filter((d) => d.isFavorite).map((d) => ({ id: d.id, title: docTitle(d.title) })),
      tree: tree(null),
      folders: await listFoldersFrom(ctx),
      tags: listTagsFrom(ctx),
    };
  }

  // ---------- Documentos ----------

  async function listDocuments(options = {}) {
    const ctx = await snapshot();
    const { tagId, folderId, parentId, favorite } = options;
    const updatedSince = options.updatedSince ? Date.parse(options.updatedSince) : NaN;
    if (options.updatedSince && Number.isNaN(updatedSince)) {
      throw new ConnectError("invalid_argument", '"updatedSince" deve ser uma data ISO 8601');
    }
    let docs = sortedVisible(ctx);
    if (tagId) docs = docs.filter((d) => Array.isArray(d.tagIds) && d.tagIds.includes(tagId));
    if (folderId) {
      const folder = ctx.folders[folderId];
      if (!folder) throw new ConnectError("not_found", "Pasta não encontrada", 404);
      const ids = new Set(Array.isArray(folder.docIds) ? folder.docIds : []);
      docs = docs.filter((d) => ids.has(d.id));
    }
    if (parentId !== undefined) {
      const target = parentId === "root" || parentId === null || parentId === "" ? null : parentId;
      docs = docs.filter((d) => (d.parentId && ctx.visible.has(d.parentId) ? d.parentId : null) === target);
    }
    if (favorite === true || favorite === "true") docs = docs.filter((d) => d.isFavorite);
    if (!Number.isNaN(updatedSince)) docs = docs.filter((d) => (d.updatedAt || 0) >= updatedSince);
    docs.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    const offset = clampOffset(options.offset);
    const limit = clampLimit(options.limit);
    return {
      total: docs.length,
      offset,
      limit,
      items: docs.slice(offset, offset + limit).map((d) => docSummary(d, ctx)),
    };
  }

  async function getDocument(id, options = {}) {
    if (typeof id !== "string" || !id) throw new ConnectError("invalid_argument", "Informe o id da página");
    const ctx = await snapshot();
    if (!ctx.visible.has(id)) throw new ConnectError("not_found", "Página não encontrada", 404);
    const doc = ctx.docs[id];
    const children = sortedVisible(ctx)
      .filter((d) => d.parentId === id)
      .map((d) => ({ id: d.id, title: docTitle(d.title) }));
    const result = {
      ...docSummary(doc, ctx),
      path: breadcrumb(doc, ctx),
      children,
      folders: folderOf(ctx, id),
    };
    if (options.includeText !== false) result.text = await docText(doc);
    return result;
  }

  /** Trecho do texto ao redor da primeira ocorrência (sem quebrar no meio de palavras grandes demais). */
  function snippet(text, normText, terms, radius = 80) {
    let at = -1;
    for (const term of terms) {
      const i = normText.indexOf(term);
      if (i !== -1 && (at === -1 || i < at)) at = i;
    }
    if (at === -1) return text.slice(0, radius * 2).replace(/\s+/g, " ").trim();
    const start = Math.max(0, at - radius);
    const end = Math.min(text.length, at + radius);
    return `${start > 0 ? "…" : ""}${text.slice(start, end).replace(/\s+/g, " ").trim()}${end < text.length ? "…" : ""}`;
  }

  /**
   * Busca por título, etiquetas e conteúdo. Todas as palavras precisam aparecer (em qualquer campo).
   * Pontuação simples: título vale mais que etiqueta, que vale mais que conteúdo.
   */
  async function search(query, options = {}) {
    const terms = normalize(query).split(/\s+/).filter(Boolean);
    if (terms.length === 0) throw new ConnectError("invalid_argument", "Informe o texto da busca");
    const ctx = await snapshot();
    let docs = sortedVisible(ctx);
    if (options.tagId) docs = docs.filter((d) => Array.isArray(d.tagIds) && d.tagIds.includes(options.tagId));
    const results = [];
    for (const doc of docs) {
      const title = normalize(docTitle(doc.title));
      const tagNames = normalize(
        (Array.isArray(doc.tagIds) ? doc.tagIds : []).map((t) => (ctx.tags[t] ? ctx.tags[t].name : "")).join(" "),
      );
      const text = await docText(doc);
      const normText = normalize(text);
      let score = 0;
      let matchedAll = true;
      for (const term of terms) {
        const inTitle = title.includes(term);
        const inTags = tagNames.includes(term);
        const inText = normText.includes(term);
        if (!inTitle && !inTags && !inText) {
          matchedAll = false;
          break;
        }
        score += (inTitle ? 10 : 0) + (inTags ? 5 : 0) + (inText ? 1 : 0);
      }
      if (!matchedAll) continue;
      results.push({
        ...docSummary(doc, ctx),
        score,
        snippet: snippet(text, normText, terms),
      });
    }
    results.sort((a, b) => b.score - a.score || Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
    const limit = clampLimit(options.limit, 20);
    return { query: String(query), total: results.length, items: results.slice(0, limit) };
  }

  // ---------- Pastas e etiquetas ----------

  async function listFoldersFrom(ctx) {
    return Object.values(ctx.folders)
      .sort((a, b) => String(a.name).localeCompare(String(b.name), "pt-BR", { sensitivity: "base" }))
      .map((f) => ({
        id: f.id,
        name: f.name,
        parentId: f.parentId && ctx.folders[f.parentId] ? f.parentId : null,
        // Atalhos para páginas escondidas somem da lista.
        docIds: (Array.isArray(f.docIds) ? f.docIds : []).filter((id) => ctx.visible.has(id)),
      }));
  }

  function listTagsFrom(ctx) {
    return Object.values(ctx.tags)
      .sort((a, b) => String(a.name).localeCompare(String(b.name), "pt-BR", { sensitivity: "base" }))
      .map((t) => ({
        ...tagSummary(t),
        documentCount: [...ctx.visible].filter((id) => (ctx.docs[id].tagIds || []).includes(t.id)).length,
      }));
  }

  async function listFolders() {
    return { items: await listFoldersFrom(await snapshot()) };
  }

  async function listTags() {
    return { items: listTagsFrom(await snapshot()) };
  }

  // ---------- Tarefas e agenda ----------

  const minutes = (m) => {
    const n = Math.max(0, Math.min(24 * 60, Number(m) || 0));
    return `${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}`;
  };

  async function listTasks(options = {}) {
    const date = checkDate(options.date, "date");
    const from = checkDate(options.from, "from");
    const to = checkDate(options.to, "to");
    const status = options.status ?? "all";
    if (!["open", "done", "all"].includes(status)) {
      throw new ConnectError("invalid_argument", '"status" deve ser open, done ou all');
    }
    const { tasks } = await loadPlanner();
    let items = Object.values(tasks).filter((t) => t && typeof t === "object");
    if (status === "open") items = items.filter((t) => !t.done);
    if (status === "done") items = items.filter((t) => t.done);
    if (options.inbox === true || options.inbox === "true") items = items.filter((t) => !t.date);
    if (date) items = items.filter((t) => t.date === date);
    if (from) items = items.filter((t) => t.date && t.date >= from);
    if (to) items = items.filter((t) => t.date && t.date <= to);
    items.sort(
      (a, b) =>
        Number(a.done) - Number(b.done) || (b.priority || 0) - (a.priority || 0) || (a.createdAt || 0) - (b.createdAt || 0),
    );
    const limit = clampLimit(options.limit, 100);
    return {
      total: items.length,
      items: items.slice(0, limit).map((t) => ({
        id: t.id,
        title: t.title,
        date: t.date || null,
        done: Boolean(t.done),
        priority: t.priority || 0,
        createdAt: new Date(t.createdAt || 0).toISOString(),
        doneAt: t.doneAt ? new Date(t.doneAt).toISOString() : null,
      })),
    };
  }

  async function listEvents(options = {}) {
    const from = checkDate(options.from, "from");
    const to = checkDate(options.to, "to");
    if (from && to && from > to) throw new ConnectError("invalid_argument", '"from" deve ser antes de "to"');
    const { events } = await loadPlanner();
    let items = Object.values(events).filter((e) => e && typeof e === "object");
    if (from) items = items.filter((e) => e.date >= from);
    if (to) items = items.filter((e) => e.date <= to);
    items.sort(
      (a, b) =>
        String(a.date).localeCompare(String(b.date)) ||
        Number(b.allDay) - Number(a.allDay) ||
        (a.start || 0) - (b.start || 0),
    );
    const limit = clampLimit(options.limit, 100);
    return {
      total: items.length,
      items: items.slice(0, limit).map((e) => ({
        id: e.id,
        title: e.title,
        date: e.date,
        allDay: Boolean(e.allDay),
        start: e.allDay ? null : minutes(e.start),
        end: e.allDay ? null : minutes(e.end),
        location: e.location || null,
        notes: e.notes || null,
        color: e.color || null,
        taskId: e.taskId || null,
      })),
    };
  }

  // ---------- Diário ----------

  async function getJournal(options = {}) {
    const from = checkDate(options.from, "from");
    const to = checkDate(options.to, "to");
    const includeText = options.includeText === true || options.includeText === "true";
    const ctx = await snapshot();
    const { dailyNotes } = await loadPlanner();
    let entries = Object.entries(dailyNotes)
      .filter(([date, id]) => DATE_RE.test(date) && typeof id === "string" && ctx.visible.has(id))
      .sort(([a], [b]) => b.localeCompare(a));
    if (from) entries = entries.filter(([date]) => date >= from);
    if (to) entries = entries.filter(([date]) => date <= to);
    const limit = clampLimit(options.limit, 31);
    const items = [];
    for (const [date, id] of entries.slice(0, limit)) {
      const doc = ctx.docs[id];
      const item = { date, documentId: id, title: docTitle(doc.title), updatedAt: new Date(doc.updatedAt || 0).toISOString() };
      if (includeText) item.text = await docText(doc);
      items.push(item);
    }
    return { total: entries.length, items };
  }

  // ---------- Escrita ----------

  function assertWritable() {
    if (!writesAllowed() || typeof dispatch !== "function") {
      throw new ConnectError(
        "write_disabled",
        "A escrita está desligada. Ative em Configurações → Slash Connect → Permitir escrita.",
        403,
      );
    }
  }

  /** Página que pode receber escrita: visível e de texto (não canvas). */
  async function writableDoc(id) {
    if (typeof id !== "string" || !id) throw new ConnectError("invalid_argument", "Informe o id da página");
    const ctx = await snapshot();
    if (!ctx.visible.has(id)) throw new ConnectError("not_found", "Página não encontrada", 404);
    return { ctx, doc: ctx.docs[id] };
  }

  function rejectCanvas(doc) {
    if (doc.kind === "canvas") {
      throw new ConnectError("unsupported", "Páginas-canvas (desenho) não recebem texto pelo Slash Connect", 409);
    }
  }

  async function createDocument(input = {}) {
    assertWritable();
    const title = checkTitle(input.title, true);
    const icon = checkIcon(input.icon);
    const content = checkContent(input.content, false);
    const parentId = input.parentId === undefined || input.parentId === null || input.parentId === "root" ? null : input.parentId;
    const tagIds = input.tagIds === undefined ? [] : input.tagIds;
    if (!Array.isArray(tagIds) || tagIds.some((t) => typeof t !== "string")) {
      throw new ConnectError("invalid_argument", '"tagIds" deve ser uma lista de ids');
    }
    const ctx = await snapshot();
    if (parentId !== null) {
      if (typeof parentId !== "string" || !ctx.visible.has(parentId)) {
        throw new ConnectError("not_found", "Página-pai não encontrada", 404);
      }
    }
    for (const tagId of tagIds) {
      if (!ctx.tags[tagId]) throw new ConnectError("not_found", `Etiqueta não encontrada: ${tagId}`, 404);
    }
    const blocks = content ? markdownToBlocks(content) : null;
    const { id } = await dispatch({
      op: "create",
      title,
      parentId,
      icon: icon ?? null,
      tagIds: [...new Set(tagIds)],
      content: blocks ? JSON.stringify(blocks) : null,
    });
    return getDocument(id);
  }

  async function updateDocument(id, input = {}) {
    assertWritable();
    const title = checkTitle(input.title, false);
    const icon = checkIcon(input.icon);
    if (title === undefined && icon === undefined) {
      throw new ConnectError("invalid_argument", 'Informe "title" e/ou "icon"');
    }
    await writableDoc(id);
    await dispatch({ op: "update", id, ...(title !== undefined && { title }), ...(icon !== undefined && { icon }) });
    return getDocument(id, { includeText: false });
  }

  async function appendToDocument(id, input = {}) {
    assertWritable();
    const content = checkContent(input.content, true);
    if (!content.trim()) throw new ConnectError("invalid_argument", '"content" está vazio');
    const { doc } = await writableDoc(id);
    rejectCanvas(doc);
    await dispatch({ op: "append", id, content: JSON.stringify(markdownToBlocks(content)) });
    return getDocument(id);
  }

  async function replaceDocumentContent(id, input = {}) {
    assertWritable();
    const content = checkContent(input.content, true);
    const { doc } = await writableDoc(id);
    rejectCanvas(doc);
    await dispatch({ op: "replace", id, content: JSON.stringify(markdownToBlocks(content)) });
    return getDocument(id);
  }

  return {
    createDocument,
    updateDocument,
    appendToDocument,
    replaceDocumentContent,
    getWorkspace,
    listDocuments,
    getDocument,
    search,
    listFolders,
    listTags,
    listTasks,
    listEvents,
    getJournal,
  };
}

module.exports = { createServices, ConnectError, normalize };
