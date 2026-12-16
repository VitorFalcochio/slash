// Aplica os comandos de escrita do Slash Connect (electron/connect/) pelos mesmos stores da interface.
//
// O processo principal já validou o pedido; aqui as regras são conferidas de novo contra o estado em
// memória, que pode estar mais novo que o arquivo (ex.: a página acabou de ser protegida ou arquivada).
import { flushPageContent, loadPageContent, writePageContentNow } from "@/lib/page-content";
import { storageWritable } from "@/lib/storage";
import { useDocuments, type Doc } from "@/store/documents";
import { useUi } from "@/store/ui";

export class CommandError extends Error {
  constructor(
    public code: string,
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

/** Mesma regra do processo principal: nem arquivada, nem protegida, nem dentro de uma protegida. */
export function isConnectVisible(docs: Record<string, Doc>, id: string) {
  const seen = new Set<string>();
  let doc: Doc | undefined = docs[id];
  if (!doc) return false;
  while (doc) {
    if (doc.isArchived || doc.isLocked || seen.has(doc.id)) return false;
    seen.add(doc.id);
    doc = doc.parentId ? docs[doc.parentId] : undefined;
  }
  return true;
}

function writableDoc(id: string) {
  const { docs } = useDocuments.getState();
  if (!isConnectVisible(docs, id)) throw new CommandError("not_found", "Página não encontrada", 404);
  const doc = docs[id];
  return doc;
}

function textDoc(id: string) {
  const doc = writableDoc(id);
  if (doc.kind === "canvas") {
    throw new CommandError("unsupported", "Páginas-canvas (desenho) não recebem texto pelo Slash Connect", 409);
  }
  return doc;
}

function parseBlocks(json: string): unknown[] {
  const blocks = JSON.parse(json);
  if (!Array.isArray(blocks)) throw new CommandError("invalid_argument", "Conteúdo inválido");
  return blocks;
}

type Block = { type?: string; content?: unknown; children?: unknown[] };

/** Parágrafo vazio no fim (o BlockNote sempre deixa um): é tirado antes de acrescentar. */
const isEmptyParagraph = (b: Block) =>
  b?.type === "paragraph" && (!Array.isArray(b.content) || b.content.length === 0) && !b.children?.length;

/** Grava o conteúdo novo, atualiza a data de edição e recarrega a página se estiver aberta. */
async function saveContent(doc: Doc, blocks: unknown[]) {
  await writePageContentNow(doc.id, JSON.stringify(blocks));
  // Descarta o conteúdo antigo guardado no arquivo principal (dados de versões antigas), como o editor faz.
  useDocuments.getState().update(doc.id, doc.content === undefined ? {} : { content: undefined });
  useUi.getState().bumpContent(doc.id);
}

/** Espera os dados carregarem (o comando pode chegar logo depois de abrir o app). */
function waitHydrated(timeoutMs = 5000) {
  if (useDocuments.getState().hydrated) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      unsubscribe();
      reject(new CommandError("app_unavailable", "O Slash ainda está carregando", 503));
    }, timeoutMs);
    const unsubscribe = useDocuments.subscribe((s) => {
      if (!s.hydrated) return;
      clearTimeout(timer);
      unsubscribe();
      resolve();
    });
  });
}

/** Aplica o comando e devolve uma descrição curta (para o aviso na tela) e o resultado. */
export async function applyConnectCommand(command: SlashConnectCommand): Promise<{ notice: string; result: unknown }> {
  await waitHydrated();
  // Se a leitura falhou ao abrir, o app não grava nada; a escrita seria perdida em silêncio.
  if (!storageWritable()) throw new CommandError("app_unavailable", "O Slash não está conseguindo salvar agora", 503);
  const store = useDocuments.getState();

  switch (command.op) {
    case "create": {
      if (command.parentId && !isConnectVisible(store.docs, command.parentId)) {
        throw new CommandError("not_found", "Página-pai não encontrada", 404);
      }
      const id = store.create(command.parentId, command.title);
      const tagIds = command.tagIds.filter((t) => store.tags[t]);
      if (command.icon || tagIds.length) {
        store.update(id, { ...(command.icon && { icon: command.icon }), ...(tagIds.length && { tagIds }) });
      }
      if (command.content) {
        try {
          await writePageContentNow(id, JSON.stringify(parseBlocks(command.content)));
        } catch (error) {
          // Sem conteúdo gravado, a página criada fica vazia: melhor não deixar meia página para trás.
          useDocuments.getState().remove(id);
          throw error;
        }
      }
      return { notice: `criou a página "${command.title || "Sem título"}"`, result: { id } };
    }

    case "update": {
      const doc = writableDoc(command.id);
      const patch: Partial<Doc> = {};
      if (command.title !== undefined) patch.title = command.title;
      if (command.icon !== undefined) patch.icon = command.icon ?? undefined;
      store.update(doc.id, patch);
      return { notice: `alterou a página "${command.title ?? doc.title ?? "Sem título"}"`, result: { id: doc.id } };
    }

    case "append": {
      const doc = textDoc(command.id);
      // O que estava sendo digitado vai para o disco antes de ler, para não ser perdido.
      flushPageContent(doc.id);
      const raw = (await loadPageContent(doc.id)) ?? doc.content ?? null;
      let existing: Block[] = [];
      if (raw) {
        try {
          existing = parseBlocks(raw) as Block[];
        } catch {
          throw new CommandError("unsupported", "O conteúdo atual da página não pôde ser lido; nada foi alterado", 409);
        }
      }
      while (existing.length && isEmptyParagraph(existing[existing.length - 1])) existing.pop();
      await saveContent(doc, [...existing, ...parseBlocks(command.content)]);
      return { notice: `escreveu na página "${doc.title || "Sem título"}"`, result: { id: doc.id } };
    }

    case "replace": {
      const doc = textDoc(command.id);
      flushPageContent(doc.id);
      await saveContent(doc, parseBlocks(command.content));
      return { notice: `reescreveu a página "${doc.title || "Sem título"}"`, result: { id: doc.id } };
    }

    default:
      throw new CommandError("invalid_argument", "Comando desconhecido");
  }
}
