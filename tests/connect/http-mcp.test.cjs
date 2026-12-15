const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { createServices } = require("../../electron/connect/services.cjs");
const { createMcpHandler, TOOL_NAMES } = require("../../electron/connect/mcp.cjs");
const { createHttpServer } = require("../../electron/connect/http-server.cjs");
const { IDS, makeStore } = require("./fixtures.cjs");

const TOKEN = "slc_teste_token";

/** Requisição HTTP crua (fetch não deixa mudar o cabeçalho Host). */
function request(port, { method = "GET", path: p = "/", headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port, method, path: p, headers: { Host: `127.0.0.1:${port}`, ...headers } },
      (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: data ? JSON.parse(data) : null }));
      },
    );
    req.on("error", reject);
    if (body !== undefined) req.write(typeof body === "string" ? body : JSON.stringify(body));
    req.end();
  });
}

const auth = { Authorization: `Bearer ${TOKEN}` };
const rpc = (port, message) => request(port, { method: "POST", path: "/mcp", headers: { ...auth, "Content-Type": "application/json" }, body: message });

let server;
let port;
const store = makeStore();
const writesBefore = JSON.stringify(store.files);

test.before(async () => {
  const services = createServices({ read: store.read });
  server = createHttpServer({ services, mcp: createMcpHandler({ services, version: "9.9.9" }), getToken: () => TOKEN, version: "9.9.9" });
  port = await server.start(0);
});

test.after(() => server.stop());

test("escuta somente em 127.0.0.1", () => {
  assert.ok(server.running);
  assert.ok(port > 0);
});

test("autenticação: sem token, token errado e esquema errado", async () => {
  assert.equal((await request(port, { path: "/v1/workspace" })).status, 401);
  assert.equal((await request(port, { path: "/v1/workspace", headers: { Authorization: "Bearer errado" } })).status, 401);
  assert.equal((await request(port, { path: "/v1/workspace", headers: { Authorization: TOKEN } })).status, 401);
  const ok = await request(port, { path: "/v1/workspace", headers: auth });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers["cache-control"], "no-store");
  assert.equal(ok.headers["access-control-allow-origin"], undefined, "sem CORS");
});

test("recusa Host diferente (DNS rebinding) e requisições de páginas web (Origin)", async () => {
  const badHost = await request(port, { path: "/v1/status", headers: { ...auth, Host: `evil.example:${port}` } });
  assert.equal(badHost.status, 403);
  const origin = await request(port, { path: "/v1/status", headers: { ...auth, Origin: "https://evil.example" } });
  assert.equal(origin.status, 403);
  const localhost = await request(port, { path: "/v1/status", headers: { ...auth, Host: `localhost:${port}` } });
  assert.equal(localhost.status, 200);
  assert.deepEqual(localhost.body, { name: "slash-connect", version: "9.9.9", readOnly: true });
});

test("somente leitura: métodos de escrita são recusados", async () => {
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    const r = await request(port, { method, path: `/v1/documents/${IDS.reuniao}`, headers: auth, body: {} });
    assert.equal(r.status, 405, method);
  }
  assert.equal((await request(port, { path: "/mcp", headers: auth })).status, 405, "GET /mcp");
  assert.equal(JSON.stringify(store.files), writesBefore, "nenhum dado foi alterado");
});

test("rotas REST", async () => {
  const docs = await request(port, { path: "/v1/documents?tag=tag-work", headers: auth });
  assert.deepEqual(docs.body.items.map((d) => d.id), [IDS.reuniao]);

  const doc = await request(port, { path: `/v1/documents/${IDS.reuniao}`, headers: auth });
  assert.match(doc.body.text, /orçamento/);
  const noText = await request(port, { path: `/v1/documents/${IDS.reuniao}?text=false`, headers: auth });
  assert.equal(noText.body.text, undefined);

  const hidden = await request(port, { path: `/v1/documents/${IDS.secreta}`, headers: auth });
  assert.equal(hidden.status, 404);
  assert.equal(hidden.body.error.code, "not_found");

  const search = await request(port, { path: `/v1/search?q=${encodeURIComponent("orçamento")}`, headers: auth });
  assert.deepEqual(search.body.items.map((d) => d.id), [IDS.reuniao]);
  assert.equal((await request(port, { path: "/v1/search", headers: auth })).status, 400);

  assert.equal((await request(port, { path: "/v1/tasks?status=open", headers: auth })).body.total, 2);
  assert.equal((await request(port, { path: "/v1/tasks?inbox=true", headers: auth })).body.total, 1);
  assert.equal((await request(port, { path: "/v1/events?from=2026-12-15&to=2026-12-15", headers: auth })).body.total, 1);
  assert.equal((await request(port, { path: "/v1/journal?text=true", headers: auth })).body.items[0].text, "Hoje foi produtivo");
  assert.equal((await request(port, { path: "/v1/tags", headers: auth })).body.items.length, 2);
  assert.equal((await request(port, { path: "/v1/folders", headers: auth })).body.items.length, 1);
  assert.equal((await request(port, { path: "/v1/tasks?date=ontem", headers: auth })).status, 400);
  assert.equal((await request(port, { path: "/v1/nada", headers: auth })).status, 404);
});

test("MCP: initialize, notificação, ping e tools/list", async () => {
  const init = await rpc(port, {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "teste", version: "1" } },
  });
  assert.equal(init.status, 200);
  assert.equal(init.body.result.protocolVersion, "2025-03-26");
  assert.equal(init.body.result.serverInfo.name, "slash-connect");
  assert.ok(init.body.result.capabilities.tools);

  const unknownVersion = await rpc(port, { jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "1999-01-01" } });
  assert.equal(unknownVersion.body.result.protocolVersion, "2025-06-18");

  const note = await rpc(port, { jsonrpc: "2.0", method: "notifications/initialized" });
  assert.equal(note.status, 202);

  assert.deepEqual((await rpc(port, { jsonrpc: "2.0", id: 3, method: "ping" })).body.result, {});

  const list = await rpc(port, { jsonrpc: "2.0", id: 4, method: "tools/list" });
  const names = list.body.result.tools.map((t) => t.name);
  assert.deepEqual(names, TOOL_NAMES);
  for (const tool of list.body.result.tools) {
    assert.equal(tool.annotations.readOnlyHint, true, tool.name);
    assert.equal(tool.inputSchema.type, "object");
  }
});

test("MCP: tools/call usa os mesmos serviços da API", async () => {
  const call = (name, args, id = 10) => rpc(port, { jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });

  const search = await call("slash_search", { query: "orcamento" });
  assert.equal(search.body.result.isError, false);
  assert.deepEqual(search.body.result.structuredContent.items.map((d) => d.id), [IDS.reuniao]);
  assert.deepEqual(JSON.parse(search.body.result.content[0].text), search.body.result.structuredContent);

  const rest = await request(port, { path: "/v1/workspace", headers: auth });
  const ws = await call("slash_workspace", {});
  assert.deepEqual(ws.body.result.structuredContent, rest.body, "MCP e REST devolvem o mesmo resultado");

  const hidden = await call("slash_get_document", { id: IDS.filhaSecreta });
  assert.equal(hidden.body.result.isError, true);
  assert.equal(hidden.body.result.content[0].text, "Página não encontrada");

  assert.equal((await call("slash_get_document", {})).body.result.isError, true, "argumento obrigatório");
  assert.equal((await call("slash_list_tasks", { status: "talvez" })).body.result.isError, true, "enum");
  assert.equal((await call("slash_list_tasks", { limit: "10" })).body.result.isError, true, "tipo");
  assert.equal((await call("slash_list_tasks", { apagar: true })).body.result.isError, true, "argumento desconhecido");

  const unknown = await call("slash_delete_document", { id: IDS.reuniao });
  assert.equal(unknown.body.error.code, -32602);
  assert.equal(JSON.stringify(store.files), writesBefore, "nenhum dado foi alterado");
});

test("MCP: erros de protocolo e lote", async () => {
  const bad = await request(port, { method: "POST", path: "/mcp", headers: auth, body: "{nao json" });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error.code, -32700);
  assert.equal((await rpc(port, { id: 1, method: "ping" })).body.error.code, -32600);
  assert.equal((await rpc(port, { jsonrpc: "2.0", id: 1, method: "resources/list" })).body.error.code, -32601);

  const batch = await rpc(port, [
    { jsonrpc: "2.0", id: 1, method: "ping" },
    { jsonrpc: "2.0", method: "notifications/initialized" },
  ]);
  assert.deepEqual(batch.body, [{ jsonrpc: "2.0", id: 1, result: {} }]);

  const unauth = await request(port, { method: "POST", path: "/mcp", body: { jsonrpc: "2.0", id: 1, method: "ping" } });
  assert.equal(unauth.status, 401);
});

test("ponte stdio repassa mensagens para /mcp", async () => {
  const bridge = spawn(process.execPath, [path.join(__dirname, "../../electron/connect/mcp-stdio.cjs")], {
    env: { ...process.env, SLASH_CONNECT_TOKEN: TOKEN, SLASH_CONNECT_PORT: String(port) },
  });
  const lines = [];
  let buffer = "";
  const got = new Promise((resolve) => {
    bridge.stdout.on("data", (chunk) => {
      buffer += chunk;
      const parts = buffer.split("\n");
      buffer = parts.pop();
      lines.push(...parts.filter(Boolean).map((l) => JSON.parse(l)));
      if (lines.length >= 2) resolve();
    });
  });
  bridge.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } })}\n`);
  bridge.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
  bridge.stdin.write(
    `${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "slash_list_tasks", arguments: { status: "open" } } })}\n`,
  );
  await got;
  bridge.kill();
  assert.equal(lines[0].id, 1);
  assert.equal(lines[0].result.serverInfo.name, "slash-connect");
  assert.equal(lines[1].id, 2);
  assert.equal(lines[1].result.structuredContent.total, 2);
});

test("ponte stdio sem token devolve erro JSON-RPC", async () => {
  const bridge = spawn(process.execPath, [path.join(__dirname, "../../electron/connect/mcp-stdio.cjs")], {
    env: { ...process.env, SLASH_CONNECT_TOKEN: "", SLASH_CONNECT_PORT: String(port) },
  });
  const line = await new Promise((resolve) => {
    bridge.stdout.once("data", (chunk) => resolve(JSON.parse(String(chunk).split("\n")[0])));
    bridge.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 7, method: "ping" })}\n`);
  });
  bridge.kill();
  assert.equal(line.id, 7);
  assert.match(line.error.message, /SLASH_CONNECT_TOKEN/);
});
