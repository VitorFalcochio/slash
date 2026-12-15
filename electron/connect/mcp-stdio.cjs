#!/usr/bin/env node
// Ponte stdio → Slash Connect, para clientes MCP que só sabem iniciar servidores por stdio.
//
// Não acessa os arquivos do Slash: repassa cada mensagem JSON-RPC (uma por linha) para
// POST http://127.0.0.1:<porta>/mcp do app aberto, que usa os mesmos serviços da API.
//
// Variáveis de ambiente:
//   SLASH_CONNECT_TOKEN  (obrigatória) token mostrado em Configurações → Slash Connect
//   SLASH_CONNECT_PORT   (opcional) porta, padrão 47821
//
// Uso: node electron/connect/mcp-stdio.cjs
// No app instalado: ELECTRON_RUN_AS_NODE=1 "<pasta do Slash>\Slash.exe" "<pasta do Slash>\resources\app.asar\electron\connect\mcp-stdio.cjs"
const readline = require("node:readline");

const TOKEN = process.env.SLASH_CONNECT_TOKEN || "";
const PORT = Number(process.env.SLASH_CONNECT_PORT) || 47821;
const ENDPOINT = `http://127.0.0.1:${PORT}/mcp`;

const write = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);

function errorFor(message, text) {
  const list = Array.isArray(message) ? message : [message];
  for (const m of list) {
    if (m && m.id !== undefined) write({ jsonrpc: "2.0", id: m.id, error: { code: -32000, message: text } });
  }
}

async function forward(line) {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return write({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "JSON inválido" } });
  }
  if (!TOKEN) return errorFor(message, "Defina SLASH_CONNECT_TOKEN com o token do Slash Connect");
  try {
    const res = await fetch(ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${TOKEN}`,
      },
      body: line,
    });
    if (res.status === 202) return;
    const text = await res.text();
    if (!res.ok) {
      let detail = text;
      try {
        detail = JSON.parse(text).error.message;
      } catch {}
      return errorFor(message, `Slash Connect respondeu ${res.status}: ${detail}`);
    }
    process.stdout.write(`${text}\n`);
  } catch {
    errorFor(message, "O Slash não está aberto ou o Slash Connect está desligado");
  }
}

// Processa em ordem, uma mensagem por vez.
let queue = Promise.resolve();
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  queue = queue.then(() => forward(line));
});
