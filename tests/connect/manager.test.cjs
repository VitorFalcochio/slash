const test = require("node:test");
const assert = require("node:assert/strict");
const net = require("node:net");
const { createConnect } = require("../../electron/connect/index.cjs");
const { makeStore } = require("./fixtures.cjs");

/** Simula o safeStorage do Electron (cifra reversível só para teste). */
const fakeSafeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(`enc:${s}`),
  decryptString: (b) => {
    const s = b.toString();
    if (!s.startsWith("enc:")) throw new Error("não cifrado");
    return s.slice(4);
  },
};

function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

function setup({ safeStorage = fakeSafeStorage, config = {}, portOverride, sendCommand } = {}) {
  let saved = structuredClone(config);
  const connect = createConnect({
    sendCommand,
    read: makeStore().read,
    readConfig: () => structuredClone(saved),
    writeConfig: (c) => (saved = structuredClone(c)),
    safeStorage,
    version: "1.0.0",
    portOverride,
  });
  return { connect, config: () => saved };
}

test("desligado por padrão: init não sobe servidor", async () => {
  const { connect } = setup();
  const status = await connect.init();
  assert.equal(status.enabled, false);
  assert.equal(status.running, false);
  assert.equal(status.host, "127.0.0.1");
});

test("ligar, consultar e desligar; preserva o resto do config.json", async () => {
  const port = await freePort();
  const { connect, config } = setup({ config: { dataDir: "E:\\SlashData" }, portOverride: port });
  const on = await connect.setEnabled(true);
  assert.equal(on.running, true);
  assert.equal(on.port, port);
  assert.equal(on.mcpUrl, `http://127.0.0.1:${port}/mcp`);
  assert.equal(config().dataDir, "E:\\SlashData");
  assert.equal(config().connect.enabled, true);

  const res = await fetch(`${on.url}/v1/status`, { headers: { Authorization: `Bearer ${connect.getToken()}` } });
  assert.equal(res.status, 200);
  assert.equal(connect.status().requests, 1);

  const off = await connect.setEnabled(false);
  assert.equal(off.running, false);
  await assert.rejects(fetch(`${on.url}/v1/status`));
});

test("token: gerado com prefixo, cifrado no config e trocado na hora", async () => {
  const port = await freePort();
  const { connect, config } = setup({ portOverride: port });
  const token = connect.getToken();
  assert.match(token, /^slc_[\w-]{43}$/);
  assert.equal(config().connect.tokenEncrypted, true);
  assert.ok(!JSON.stringify(config()).includes(token), "token não fica em texto puro");

  await connect.setEnabled(true);
  const url = connect.status().url;
  const next = connect.regenerateToken();
  assert.notEqual(next, token);
  assert.equal((await fetch(`${url}/v1/status`, { headers: { Authorization: `Bearer ${token}` } })).status, 401);
  assert.equal((await fetch(`${url}/v1/status`, { headers: { Authorization: `Bearer ${next}` } })).status, 200);
  await connect.stop();
});

test("token sobrevive a reinício (lido do config)", () => {
  const first = setup();
  const token = first.connect.getToken();
  const second = setup({ config: first.config() });
  assert.equal(second.connect.getToken(), token);
});

test("sem cifra disponível, guarda em texto e marca tokenEncrypted=false", () => {
  const { connect, config } = setup({ safeStorage: { isEncryptionAvailable: () => false } });
  const token = connect.getToken();
  assert.equal(config().connect.token, token);
  assert.equal(config().connect.tokenEncrypted, false);
});

test("porta ocupada vira mensagem de erro no status, sem derrubar o app", async () => {
  const blocker = net.createServer();
  await new Promise((r) => blocker.listen(0, "127.0.0.1", r));
  const port = blocker.address().port;
  const { connect } = setup({ portOverride: port });
  const status = await connect.setEnabled(true);
  assert.equal(status.running, false);
  assert.match(status.error, /já está em uso/);
  blocker.close();
});

test("permitir escrita: desligada por padrão, liga/desliga e é guardada", async () => {
  const { connect, config } = setup();
  assert.equal(connect.status().allowWrites, false);
  assert.equal(connect.setAllowWrites(true).allowWrites, true);
  assert.equal(config().connect.allowWrites, true);
  assert.equal(connect.setAllowWrites(false).allowWrites, false);
});

test("escrita passa pela janela; erros dela viram erros da API", async () => {
  const sent = [];
  let reply = { ok: true, result: { id: "00000000-0000-4000-8000-000000000002" } };
  const { connect } = setup({ sendCommand: async (c) => (sent.push(c), reply) });
  connect.setAllowWrites(true);
  const doc = await connect.services.updateDocument("00000000-0000-4000-8000-000000000002", { title: "x" });
  assert.equal(doc.id, "00000000-0000-4000-8000-000000000002");
  assert.deepEqual(sent, [{ op: "update", id: "00000000-0000-4000-8000-000000000002", title: "x" }]);
  assert.equal(connect.status().writes, 1);
  assert.ok(connect.status().lastWriteAt);

  reply = { ok: false, error: { code: "app_unavailable", message: "O Slash ainda está carregando", status: 503 } };
  await assert.rejects(connect.services.updateDocument("00000000-0000-4000-8000-000000000002", { title: "y" }), {
    code: "app_unavailable",
    status: 503,
    message: "O Slash ainda está carregando",
  });
  assert.equal(connect.status().writes, 1, "falha não conta como escrita");
});

test("sem janela (sendCommand ausente) a escrita dá 503", async () => {
  const { connect } = setup();
  connect.setAllowWrites(true);
  await assert.rejects(connect.services.createDocument({ title: "x" }), { code: "app_unavailable", status: 503 });
});
