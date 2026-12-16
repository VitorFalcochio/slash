// Gerenciador do Slash Connect: liga/desliga o servidor, guarda o token e informa o status.
//
// A configuração fica no config.json do app (AppData\Slash), fora da pasta de dados e fora do repositório:
//   { "connect": { "enabled": false, "allowWrites": false, "port": 47821, "token": "<cifrado ou texto>", "tokenEncrypted": true } }
// Quando o sistema oferece (Windows: DPAPI), o token é cifrado com o safeStorage do Electron.
const crypto = require("node:crypto");
const { createServices, ConnectError } = require("./services.cjs");
const { createMcpHandler } = require("./mcp.cjs");
const { createHttpServer, HOST } = require("./http-server.cjs");

const DEFAULT_PORT = 47821;

const newToken = () => `slc_${crypto.randomBytes(32).toString("base64url")}`;

/**
 * @param {{
 *   read: (name: string) => Promise<string | null>,
 *   readConfig: () => any,
 *   writeConfig: (config: any) => void,
 *   safeStorage?: { isEncryptionAvailable(): boolean, encryptString(s: string): Buffer, decryptString(b: Buffer): string },
 *   sendCommand?: (command: object) => Promise<{ ok: boolean, result?: any, error?: { code: string, message: string, status?: number } }>,
 *   version?: string,
 *   portOverride?: number,
 * }} deps
 *   `sendCommand` entrega um comando de escrita para a janela do app (ver ConnectBridge no renderer).
 */
function createConnect({ read, readConfig, writeConfig, safeStorage, sendCommand, version = "0.0.0", portOverride }) {
  const writesAllowed = () => Boolean(settings().allowWrites);
  let writes = 0;
  let lastWriteAt = null;

  async function dispatch(command) {
    if (typeof sendCommand !== "function") throw new ConnectError("app_unavailable", "A janela do Slash não está disponível", 503);
    const response = await sendCommand(command);
    if (!response || !response.ok) {
      const error = (response && response.error) || {};
      throw new ConnectError(error.code || "write_failed", error.message || "Não foi possível gravar", error.status || 500);
    }
    writes += 1;
    lastWriteAt = Date.now();
    return response.result;
  }

  const services = createServices({ read, dispatch, writesAllowed });
  const mcp = createMcpHandler({ services, version, writesAllowed });
  let token = null;
  let lastError = null;
  let startedAt = null;
  let requests = 0;
  let lastRequestAt = null;

  const server = createHttpServer({
    services,
    mcp,
    version,
    getToken: () => token,
    writesAllowed,
    onRequest: () => {
      requests += 1;
      lastRequestAt = Date.now();
    },
  });

  const canEncrypt = () => {
    try {
      return Boolean(safeStorage && safeStorage.isEncryptionAvailable());
    } catch {
      return false;
    }
  };

  function settings() {
    return { enabled: false, allowWrites: false, port: DEFAULT_PORT, ...(readConfig().connect || {}) };
  }

  function saveSettings(patch) {
    const config = readConfig();
    writeConfig({ ...config, connect: { ...settings(), ...patch } });
  }

  function loadToken() {
    const { token: stored, tokenEncrypted } = settings();
    if (!stored) return null;
    if (!tokenEncrypted) return stored;
    try {
      return safeStorage.decryptString(Buffer.from(stored, "base64"));
    } catch {
      // Cifrado em outro usuário/computador: não dá para recuperar, gera outro.
      return null;
    }
  }

  function storeToken(value) {
    if (canEncrypt()) {
      saveSettings({ token: safeStorage.encryptString(value).toString("base64"), tokenEncrypted: true });
    } else {
      saveSettings({ token: value, tokenEncrypted: false });
    }
    token = value;
  }

  function ensureToken() {
    if (!token) token = loadToken();
    if (!token) storeToken(newToken());
    return token;
  }

  const port = () => portOverride ?? (Number.isInteger(settings().port) ? settings().port : DEFAULT_PORT);

  async function start() {
    ensureToken();
    try {
      await server.start(port());
      startedAt = Date.now();
      lastError = null;
    } catch (error) {
      lastError =
        error && error.code === "EADDRINUSE"
          ? `A porta ${port()} já está em uso por outro programa`
          : `Não foi possível iniciar: ${error && error.message}`;
    }
  }

  async function stop() {
    await server.stop();
    startedAt = null;
  }

  function status() {
    const { enabled } = settings();
    const p = server.running ? server.port : port();
    return {
      enabled: Boolean(enabled),
      running: server.running,
      host: HOST,
      port: p,
      url: `http://${HOST}:${p}`,
      mcpUrl: `http://${HOST}:${p}/mcp`,
      error: enabled ? lastError : null,
      allowWrites: writesAllowed(),
      writes,
      lastWriteAt,
      startedAt,
      requests,
      lastRequestAt,
      tokenEncrypted: Boolean(settings().tokenEncrypted),
    };
  }

  return {
    services,
    /** Chamado ao abrir o app: só sobe o servidor se a integração estiver ligada. */
    async init() {
      if (settings().enabled) await start();
      return status();
    },
    async setEnabled(enabled) {
      saveSettings({ enabled: Boolean(enabled) });
      if (enabled) await start();
      else await stop();
      return status();
    },
    /** Libera ou bloqueia criar e editar páginas pelo Slash Connect. */
    setAllowWrites(allow) {
      saveSettings({ allowWrites: Boolean(allow) });
      return status();
    },
    status,
    getToken: () => ensureToken(),
    /** Troca o token; o antigo deixa de funcionar na hora. */
    regenerateToken() {
      storeToken(newToken());
      return token;
    },
    stop,
  };
}

module.exports = { createConnect, DEFAULT_PORT };
