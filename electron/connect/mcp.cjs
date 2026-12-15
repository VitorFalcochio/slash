// Camada MCP (Model Context Protocol) do Slash Connect.
//
// JSON-RPC 2.0 sem estado, servido em POST /mcp pela mesma API HTTP (transporte "Streamable HTTP",
// respondendo sempre com application/json). Todas as ferramentas chamam os serviços de services.cjs,
// os mesmos usados pelas rotas REST. Nesta fase só existem ferramentas de leitura.
const { ConnectError } = require("./services.cjs");

const SUPPORTED_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const LATEST_VERSION = SUPPORTED_VERSIONS[0];

const DATE = { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", description: "Data no formato AAAA-MM-DD" };
const LIMIT = { type: "integer", minimum: 1, maximum: 200 };
const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

/** Ferramentas: nome → descrição, esquema de entrada e qual serviço chamar. */
const TOOLS = [
  {
    name: "slash_workspace",
    title: "Estrutura do workspace",
    description:
      "Visão geral do Slash: árvore de páginas, favoritas, pastas, etiquetas e contagens. Use primeiro para se orientar.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    run: (s) => s.getWorkspace(),
  },
  {
    name: "slash_list_documents",
    title: "Listar páginas",
    description: "Lista páginas (mais recentes primeiro), com filtros opcionais por etiqueta, pasta, página-pai e favoritas.",
    inputSchema: {
      type: "object",
      properties: {
        tagId: { type: "string" },
        folderId: { type: "string" },
        parentId: { type: "string", description: 'Id da página-pai, ou "root" para páginas na raiz' },
        favorite: { type: "boolean" },
        updatedSince: { type: "string", description: "Data/hora ISO 8601" },
        limit: LIMIT,
        offset: { type: "integer", minimum: 0 },
      },
      additionalProperties: false,
    },
    run: (s, a) => s.listDocuments(a),
  },
  {
    name: "slash_get_document",
    title: "Ler página",
    description: "Lê uma página: metadados, caminho, subpáginas, pastas e o texto completo extraído.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" }, includeText: { type: "boolean", default: true } },
      required: ["id"],
      additionalProperties: false,
    },
    run: (s, a) => s.getDocument(a.id, { includeText: a.includeText }),
  },
  {
    name: "slash_search",
    title: "Buscar",
    description:
      "Busca páginas por título, etiquetas e conteúdo (sem diferenciar acentos ou maiúsculas). Todas as palavras precisam aparecer.",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string", minLength: 1 }, tagId: { type: "string" }, limit: LIMIT },
      required: ["query"],
      additionalProperties: false,
    },
    run: (s, a) => s.search(a.query, a),
  },
  {
    name: "slash_list_tasks",
    title: "Listar tarefas",
    description: "Tarefas do planejamento diário. Sem data = caixa de entrada.",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["open", "done", "all"], default: "all" },
        date: DATE,
        from: DATE,
        to: DATE,
        inbox: { type: "boolean", description: "Só tarefas sem data" },
        limit: LIMIT,
      },
      additionalProperties: false,
    },
    run: (s, a) => s.listTasks(a),
  },
  {
    name: "slash_list_events",
    title: "Listar eventos da agenda",
    description: "Compromissos da agenda num intervalo de datas (horários locais HH:MM).",
    inputSchema: {
      type: "object",
      properties: { from: DATE, to: DATE, limit: LIMIT },
      additionalProperties: false,
    },
    run: (s, a) => s.listEvents(a),
  },
  {
    name: "slash_journal",
    title: "Diário",
    description: "Notas do diário (uma por dia), da mais recente para a mais antiga; opcionalmente com o texto.",
    inputSchema: {
      type: "object",
      properties: { from: DATE, to: DATE, includeText: { type: "boolean", default: false }, limit: LIMIT },
      additionalProperties: false,
    },
    run: (s, a) => s.getJournal(a),
  },
  {
    name: "slash_list_tags",
    title: "Listar etiquetas",
    description: "Etiquetas e quantas páginas visíveis usam cada uma.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    run: (s) => s.listTags(),
  },
  {
    name: "slash_list_folders",
    title: "Listar pastas",
    description: "Pastas da seção Organizar, com os ids das páginas de cada uma.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    run: (s) => s.listFolders(),
  },
];

const INSTRUCTIONS =
  "Slash Connect dá acesso somente leitura ao workspace local do Slash (páginas, pastas, etiquetas, tarefas, agenda e diário). " +
  "Páginas na lixeira ou protegidas por senha nunca aparecem. Comece por slash_workspace ou slash_search.";

const rpcError = (id, code, message, data) => ({
  jsonrpc: "2.0",
  id: id ?? null,
  error: data === undefined ? { code, message } : { code, message, data },
});

/** Confere tipos básicos do esquema (o suficiente para recusar argumentos errados com mensagem clara). */
function validateArgs(tool, args) {
  if (args === undefined || args === null) args = {};
  if (typeof args !== "object" || Array.isArray(args)) throw new ConnectError("invalid_argument", "arguments deve ser um objeto");
  const { properties = {}, required = [] } = tool.inputSchema;
  for (const name of required) {
    if (args[name] === undefined) throw new ConnectError("invalid_argument", `Falta o argumento "${name}"`);
  }
  for (const [name, value] of Object.entries(args)) {
    const spec = properties[name];
    if (!spec) throw new ConnectError("invalid_argument", `Argumento desconhecido "${name}"`);
    const type = spec.type === "integer" ? "number" : spec.type;
    if (typeof value !== type) throw new ConnectError("invalid_argument", `"${name}" deve ser do tipo ${spec.type}`);
    if (spec.enum && !spec.enum.includes(value)) {
      throw new ConnectError("invalid_argument", `"${name}" deve ser um de: ${spec.enum.join(", ")}`);
    }
  }
  return args;
}

/**
 * Cria o tratador MCP.
 * @param {{ services: ReturnType<import("./services.cjs").createServices>, version?: string }} deps
 */
function createMcpHandler({ services, version = "0.0.0" }) {
  const publicTools = TOOLS.map(({ name, title, description, inputSchema }) => ({
    name,
    title,
    description,
    inputSchema,
    annotations: { title, ...READ_ONLY },
  }));

  async function handleMessage(message) {
    if (!message || typeof message !== "object" || message.jsonrpc !== "2.0" || typeof message.method !== "string") {
      return rpcError(message && message.id, -32600, "Requisição JSON-RPC inválida");
    }
    const { id, method, params } = message;
    const isNotification = id === undefined;

    // Notificações (ex.: notifications/initialized) não têm resposta.
    if (isNotification) return null;

    switch (method) {
      case "initialize": {
        const requested = params && params.protocolVersion;
        return {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: SUPPORTED_VERSIONS.includes(requested) ? requested : LATEST_VERSION,
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: "slash-connect", title: "Slash Connect", version },
            instructions: INSTRUCTIONS,
          },
        };
      }
      case "ping":
        return { jsonrpc: "2.0", id, result: {} };
      case "tools/list":
        return { jsonrpc: "2.0", id, result: { tools: publicTools } };
      case "tools/call": {
        const tool = TOOLS.find((t) => t.name === (params && params.name));
        if (!tool) return rpcError(id, -32602, `Ferramenta desconhecida: ${params && params.name}`);
        try {
          const args = validateArgs(tool, params.arguments);
          const result = await tool.run(services, args);
          return {
            jsonrpc: "2.0",
            id,
            result: { content: [{ type: "text", text: JSON.stringify(result, null, 2) }], structuredContent: result, isError: false },
          };
        } catch (error) {
          // Erros esperados (argumento inválido, página não encontrada) voltam como resultado de ferramenta,
          // para a IA poder corrigir a chamada. Detalhes internos não são expostos.
          const known = error instanceof ConnectError;
          return {
            jsonrpc: "2.0",
            id,
            result: {
              content: [{ type: "text", text: known ? error.message : "Erro interno do Slash Connect" }],
              isError: true,
            },
          };
        }
      }
      default:
        return rpcError(id, -32601, `Método não suportado: ${method}`);
    }
  }

  /** Recebe o corpo já convertido de JSON (objeto ou lote) e devolve a resposta, ou null se não há. */
  async function handle(body) {
    if (Array.isArray(body)) {
      if (body.length === 0) return rpcError(null, -32600, "Lote vazio");
      const responses = (await Promise.all(body.map(handleMessage))).filter(Boolean);
      return responses.length ? responses : null;
    }
    return handleMessage(body);
  }

  return { handle, tools: publicTools };
}

module.exports = { createMcpHandler, SUPPORTED_VERSIONS, TOOL_NAMES: TOOLS.map((t) => t.name) };
