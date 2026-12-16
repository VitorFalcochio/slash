// API HTTP local do Slash Connect.
//
// Segurança:
//   - escuta só em 127.0.0.1 (fixo, sem opção de mudar) e recusa conexões que não sejam de loopback;
//   - toda requisição precisa de "Authorization: Bearer <token>" (comparação em tempo constante);
//   - o cabeçalho Host precisa ser 127.0.0.1/localhost na porta certa (proteção contra DNS rebinding);
//   - requisições com cabeçalho Origin (vindas de páginas web no navegador) são recusadas;
//   - sem CORS; escrita só nas rotas de página listadas em `writeRoutes`, só com JSON e só se
//     "Permitir escrita" estiver ligado (a checagem fica nos serviços);
//   - corpo limitado e muitas falhas de autenticação seguidas são freadas.
const http = require("node:http");
const crypto = require("node:crypto");
const { ConnectError } = require("./services.cjs");

const HOST = "127.0.0.1";
const MAX_BODY = 1024 * 1024;
const AUTH_WINDOW_MS = 60_000;
const AUTH_MAX_FAILURES = 30;

function tokenMatches(expected, received) {
  if (!expected || typeof received !== "string") return false;
  // Hash dos dois lados: mesmo tamanho para timingSafeEqual, sem vazar o tamanho do token.
  const a = crypto.createHash("sha256").update(expected).digest();
  const b = crypto.createHash("sha256").update(received).digest();
  return crypto.timingSafeEqual(a, b);
}

const isLoopback = (address) => address === "127.0.0.1" || address === "::ffff:127.0.0.1" || address === "::1";

function send(res, status, body, headers = {}) {
  const payload = body === undefined ? "" : JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...headers,
  });
  res.end(payload);
}

const sendError = (res, status, code, message, headers) => send(res, status, { error: { code, message } }, headers);

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new ConnectError("payload_too_large", "Corpo da requisição grande demais", 413));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

/** Converte "true"/"false" da query string. */
const bool = (value) => (value === undefined ? undefined : value === "true" || value === "1");
const opt = (value) => (value === null ? undefined : value);

/**
 * Cria o servidor (ainda parado).
 * @param {{
 *   services: ReturnType<import("./services.cjs").createServices>,
 *   mcp: ReturnType<import("./mcp.cjs").createMcpHandler>,
 *   getToken: () => string | null,
 *   version?: string,
 *   onRequest?: (info: { method: string, path: string, status: number }) => void,
 *   writesAllowed?: () => boolean,
 * }} deps
 */
function createHttpServer({ services, mcp, getToken, version = "0.0.0", onRequest, writesAllowed = () => false }) {
  let server = null;
  let port = null;
  let authFailures = [];

  /** Rotas de escrita: [método, padrão, função(corpo, match), status de sucesso]. */
  const writeRoutes = [
    ["POST", /^\/v1\/documents$/, (body) => services.createDocument(body), 201],
    ["PATCH", /^\/v1\/documents\/([^/]+)$/, (body, m) => services.updateDocument(decodeURIComponent(m[1]), body), 200],
    ["POST", /^\/v1\/documents\/([^/]+)\/append$/, (body, m) => services.appendToDocument(decodeURIComponent(m[1]), body), 200],
    ["PUT", /^\/v1\/documents\/([^/]+)\/content$/, (body, m) => services.replaceDocumentContent(decodeURIComponent(m[1]), body), 200],
  ];

  async function readJson(req) {
    if (!/^application\/json\b/i.test(String(req.headers["content-type"] || ""))) {
      throw new ConnectError("unsupported_media_type", "Envie o corpo como application/json", 415);
    }
    try {
      const body = JSON.parse(await readBody(req));
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error();
      return body;
    } catch (error) {
      if (error instanceof ConnectError) throw error;
      throw new ConnectError("invalid_json", "O corpo deve ser um objeto JSON válido");
    }
  }

  /** Rotas REST de leitura (GET). Recebem os parâmetros da URL e devolvem o JSON da resposta. */
  const routes = [
    [/^\/v1\/status$/, () => ({ name: "slash-connect", version, readOnly: !writesAllowed() })],
    [/^\/v1\/workspace$/, () => services.getWorkspace()],
    [
      /^\/v1\/documents$/,
      (q) =>
        services.listDocuments({
          tagId: opt(q.get("tag")),
          folderId: opt(q.get("folder")),
          parentId: opt(q.get("parent")),
          favorite: bool(opt(q.get("favorite"))),
          updatedSince: opt(q.get("updatedSince")),
          limit: opt(q.get("limit")),
          offset: opt(q.get("offset")),
        }),
    ],
    [
      /^\/v1\/documents\/([^/]+)$/,
      (q, m) => services.getDocument(decodeURIComponent(m[1]), { includeText: bool(opt(q.get("text"))) !== false }),
    ],
    [
      /^\/v1\/search$/,
      (q) => services.search(q.get("q") ?? "", { tagId: opt(q.get("tag")), limit: opt(q.get("limit")) }),
    ],
    [/^\/v1\/folders$/, () => services.listFolders()],
    [/^\/v1\/tags$/, () => services.listTags()],
    [
      /^\/v1\/tasks$/,
      (q) =>
        services.listTasks({
          status: opt(q.get("status")),
          date: opt(q.get("date")),
          from: opt(q.get("from")),
          to: opt(q.get("to")),
          inbox: bool(opt(q.get("inbox"))),
          limit: opt(q.get("limit")),
        }),
    ],
    [
      /^\/v1\/events$/,
      (q) => services.listEvents({ from: opt(q.get("from")), to: opt(q.get("to")), limit: opt(q.get("limit")) }),
    ],
    [
      /^\/v1\/journal$/,
      (q) =>
        services.getJournal({
          from: opt(q.get("from")),
          to: opt(q.get("to")),
          includeText: bool(opt(q.get("text"))),
          limit: opt(q.get("limit")),
        }),
    ],
  ];

  function tooManyFailures() {
    const now = Date.now();
    authFailures = authFailures.filter((t) => now - t < AUTH_WINDOW_MS);
    return authFailures.length >= AUTH_MAX_FAILURES;
  }

  async function handle(req, res) {
    if (!isLoopback(req.socket.remoteAddress)) return sendError(res, 403, "forbidden", "Acesso só pelo próprio computador");

    const host = String(req.headers.host || "").toLowerCase();
    if (host !== `${HOST}:${port}` && host !== `localhost:${port}`) {
      return sendError(res, 403, "forbidden", "Host não permitido");
    }
    if (req.headers.origin !== undefined) {
      return sendError(res, 403, "forbidden", "Requisições de páginas web não são permitidas");
    }

    if (tooManyFailures()) return sendError(res, 429, "rate_limited", "Muitas tentativas. Aguarde um minuto.");
    const auth = String(req.headers.authorization || "");
    const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : null;
    if (!tokenMatches(getToken(), token)) {
      authFailures.push(Date.now());
      return sendError(res, 401, "unauthorized", "Token ausente ou inválido", { "WWW-Authenticate": "Bearer" });
    }

    const url = new URL(req.url, `http://${HOST}:${port}`);

    if (url.pathname === "/mcp") {
      if (req.method !== "POST") return sendError(res, 405, "method_not_allowed", "Use POST em /mcp", { Allow: "POST" });
      let body;
      try {
        body = JSON.parse(await readBody(req));
      } catch (error) {
        if (error instanceof ConnectError) return sendError(res, error.status, error.code, error.message);
        return send(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "JSON inválido" } });
      }
      const response = await mcp.handle(body);
      if (response === null) {
        res.writeHead(202, { "Cache-Control": "no-store" });
        return res.end();
      }
      return send(res, 200, response);
    }

    if (req.method !== "GET") {
      for (const [method, pattern, run, status] of writeRoutes) {
        const match = pattern.exec(url.pathname);
        if (match && method === req.method) return send(res, status, await run(await readJson(req), match));
      }
      return sendError(res, 405, "method_not_allowed", "Método não permitido nesta rota");
    }
    for (const [pattern, run] of routes) {
      const match = pattern.exec(url.pathname);
      if (match) return send(res, 200, await run(url.searchParams, match));
    }
    return sendError(res, 404, "not_found", "Rota não encontrada");
  }

  function listener(req, res) {
    handle(req, res)
      .catch((error) => {
        if (error instanceof ConnectError) return sendError(res, error.status, error.code, error.message);
        console.error("[Slash Connect] erro", error);
        if (!res.headersSent) sendError(res, 500, "internal_error", "Erro interno do Slash Connect");
      })
      .finally(() => {
        onRequest?.({ method: req.method, path: (req.url || "").split("?")[0], status: res.statusCode });
      });
  }

  return {
    /** Começa a escutar. `requestedPort` 0 escolhe uma porta livre (usado nos testes). */
    start(requestedPort) {
      if (server) return Promise.resolve(port);
      return new Promise((resolve, reject) => {
        const s = http.createServer(listener);
        s.headersTimeout = 10_000;
        s.requestTimeout = 30_000;
        s.once("error", reject);
        s.listen(requestedPort, HOST, () => {
          s.off("error", reject);
          server = s;
          port = s.address().port;
          resolve(port);
        });
      });
    },
    stop() {
      if (!server) return Promise.resolve();
      const s = server;
      server = null;
      port = null;
      return new Promise((resolve) => {
        s.close(() => resolve());
        s.closeAllConnections?.();
      });
    },
    get port() {
      return port;
    },
    get running() {
      return server !== null;
    },
  };
}

module.exports = { createHttpServer, HOST, tokenMatches };
