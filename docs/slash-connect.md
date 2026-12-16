# Slash Connect

Camada de integração **local** que permite a agentes de IA (como o Alter, o "segundo cérebro") consultar os dados
do Slash (páginas, pastas, etiquetas, tarefas, agenda e diário) e, com permissão, **criar páginas e escrever nelas**.

- Fase 01: leitura.
- Fase 02: escrita de páginas (criar, renomear, acrescentar e substituir conteúdo), desligada por padrão.

- API HTTP REST em `http://127.0.0.1:47821/v1/...`
- Servidor MCP (Model Context Protocol) em `http://127.0.0.1:47821/mcp`, mais uma ponte stdio
- Desligado por padrão; liga em **Configurações → Slash Connect**. A escrita tem uma chave própria,
  **Permitir escrita**, também desligada por padrão.

## Arquitetura

```
Renderer (Next + Zustand) ──IPC storage:set──▶ Processo principal (main.cjs) ──▶ arquivos JSON (DATA_DIR)
                                                     │  (único que grava)              ▲
                                                     │                                  │ leitura
                                                     ▼                                  │
                                   electron/connect/ ── readForConnect(name) ───────────┘
                                     index.cjs        gerenciador: liga/desliga, escrita, token, status
                                     services.cjs     regras de acesso, consultas e validação da escrita
                                     markdown.cjs     Markdown → blocos do BlockNote
                                     text-extract.cjs texto puro do BlockNote / Excalidraw
                                     http-server.cjs  REST + autenticação ─┐
                                     mcp.cjs          JSON-RPC / MCP ──────┴─▶ mesmos serviços
                                     mcp-stdio.cjs    ponte stdio → POST /mcp (processo separado)
```

Decisões principais:

| Decisão | Motivo |
| --- | --- |
| O servidor roda **dentro do processo principal do Electron** | Nenhum processo externo abre os arquivos JSON. A leitura usa a mesma fila de gravação do app, ou seja, o conteúdo ainda não gravado (até 300 ms) já aparece nas consultas. |
| `readForConnect` só aceita `slash-documents`, `slash-planner`, `page-<uuid>` e `canvas-<uuid>` | O `slash-settings` (com o hash da senha mestra) nunca é lido. |
| Serviços recebem uma função `read` injetada | Os testes rodam com Node puro, sem Electron, e a regra de visibilidade fica num só lugar. |
| REST e MCP chamam os **mesmos** serviços | Mesmas regras e mesmos resultados (um teste compara os dois). |
| Sem dependências novas | O MCP necessário (initialize, ping, tools/list, tools/call) é pequeno e foi escrito sobre JSON-RPC. |
| A escrita é aplicada **pela janela do app**, nunca direto nos arquivos | O app guarda o estado em memória e regrava os arquivos a cada mudança: uma escrita direta seria desfeita na próxima gravação (ou desfaria a do app). Ver "Escrita" abaixo. |
| Arquivos em `electron/connect/` | Entram no instalador pelo `electron/**` já configurado no `electron-builder`. Os testes (`tests/`) ficam fora do pacote. |

## Regras de visibilidade

Valem para listagens, busca, índice de texto e leitura direta:

1. **Páginas arquivadas** (lixeira) não aparecem.
2. **Páginas protegidas por senha** não aparecem, **nem as subpáginas delas**. No app a proteção não é herdada,
   mas expor a subpágina revelaria a página protegida (pelo caminho e pelo `parentId`). Por isso a escolha foi a
   opção conservadora.
3. Página escondida e id inexistente dão a mesma resposta (`404 not_found`), sem confirmar que a página existe.
4. Pastas só listam atalhos para páginas visíveis. A contagem das etiquetas só conta páginas visíveis.
   O diário só lista notas visíveis; se a página "Diário" estiver protegida, nenhuma nota aparece.
5. Tarefas e eventos não têm vínculo com páginas, então aparecem todos.

## Segurança

- Escuta **apenas em `127.0.0.1`** (fixo, sem configuração para mudar) e recusa conexões que não venham do loopback.
- **Token Bearer** obrigatório em todas as rotas, inclusive `/v1/status` e `/mcp`. A comparação é feita em tempo
  constante (SHA-256 + `timingSafeEqual`).
- **DNS rebinding**: o cabeçalho `Host` precisa ser `127.0.0.1:<porta>` ou `localhost:<porta>`.
- Requisições com cabeçalho **`Origin`** (feitas por páginas web no navegador) são recusadas. Não há CORS.
- **Escrita só com permissão**: sem "Permitir escrita", as rotas de escrita respondem `403 write_disabled` e as
  ferramentas MCP de escrita nem aparecem. Não existe operação de apagar.
- Rotas de escrita exigem `Content-Type: application/json` (`415` se faltar) e corpo JSON em forma de objeto.
- Corpo de no máximo 1 MiB, timeouts de cabeçalho e requisição, e 30 falhas de autenticação por minuto
  (acima disso a resposta é `429`).
- Respostas com `Cache-Control: no-store`. Erros internos não expõem detalhes nem caminhos.

### Token

- Formato `slc_` + 32 bytes aleatórios em base64url. É gerado na primeira vez que a integração é ligada ou que o
  token é pedido.
- Fica guardado no `config.json` do app (`%APPDATA%\Slash\config.json`), **fora do repositório e fora da pasta de
  dados** (backups e cópias da pasta de dados não levam o token).
- Quando o sistema oferece, o token é cifrado com o `safeStorage` do Electron (DPAPI no Windows). Nesse caso
  `tokenEncrypted: true`. Sem cifra disponível, ele é guardado em texto e a flag fica `false`.
- **Gerar novo token** invalida o anterior na hora.

```json
{ "dataDir": "E:\\SlashData", "connect": { "enabled": true, "allowWrites": false, "port": 47821, "token": "<base64 cifrado>", "tokenEncrypted": true } }
```

Variáveis de ambiente (desenvolvimento e testes): `SLASH_CONNECT_PORT` troca a porta.
`SLASH_CONFIG_FILE` e `SLASH_DATA_DIR` isolam a configuração e os dados.

## API REST

Todas as rotas exigem o cabeçalho `Authorization: Bearer <token>`. As rotas de leitura usam `GET`. As datas da agenda seguem o formato
`AAAA-MM-DD` (fuso local); os horários, `HH:MM`.

| Rota | Parâmetros | Retorno |
| --- | --- | --- |
| `/v1/status` | — | `{ name, version, readOnly }` (`readOnly: false` com a escrita liberada) |
| `/v1/workspace` | — | contagens, árvore de páginas, favoritas, pastas, etiquetas, `journalId` |
| `/v1/documents` | `tag`, `folder`, `parent` (id ou `root`), `favorite`, `updatedSince` (ISO), `limit` (≤200), `offset` | `{ total, offset, limit, items[] }` (mais recentes primeiro) |
| `/v1/documents/:id` | `text=false` para omitir o texto | metadados, `path`, `children`, `folders`, `text` |
| `/v1/search` | `q` (obrigatório), `tag`, `limit` | `{ query, total, items[] }` com `score` e `snippet` |
| `/v1/folders` | — | `{ items[] }` |
| `/v1/tags` | — | `{ items[] }` com `documentCount` |
| `/v1/tasks` | `status` (`open`/`done`/`all`), `date`, `from`, `to`, `inbox`, `limit` | `{ total, items[] }` |
| `/v1/events` | `from`, `to`, `limit` | `{ total, items[] }` |
| `/v1/journal` | `from`, `to`, `text=true`, `limit` | `{ total, items[] }` (mais recente primeiro) |

### Escrita (com "Permitir escrita" ligado)

| Rota | Corpo JSON | Retorno |
| --- | --- | --- |
| `POST /v1/documents` | `title` (obrigatório), `content` (Markdown), `parentId` (id ou `root`), `icon` (emoji), `tagIds` | `201` + a página criada (como `GET /v1/documents/:id`) |
| `PATCH /v1/documents/:id` | `title` e/ou `icon` (`""` remove o ícone) | a página, sem o texto |
| `POST /v1/documents/:id/append` | `content` (Markdown) | a página com o texto completo |
| `PUT /v1/documents/:id/content` | `content` (Markdown); substitui **todo** o conteúdo | a página com o texto completo |

```powershell
$h = @{ Authorization = "Bearer slc_..." }
$body = @{ title = "Resumo da semana"; content = "# Resumo`n- item **importante**" } | ConvertTo-Json
Invoke-RestMethod "http://127.0.0.1:47821/v1/documents" -Method Post -Headers $h -ContentType "application/json; charset=utf-8" -Body ([Text.Encoding]::UTF8.GetBytes($body))
```

Erros: `{ "error": { "code", "message" } }`. Os códigos são `unauthorized` (401), `forbidden` (403),
`write_disabled` (403), `not_found` (404), `method_not_allowed` (405), `unsupported` (409, ex.: página-canvas),
`unsupported_media_type` (415), `invalid_argument` / `invalid_json` (400), `rate_limited` (429),
`data_unavailable` / `app_unavailable` (503), `timeout` (504) e `internal_error` (500).

```powershell
$h = @{ Authorization = "Bearer slc_..." }
Invoke-RestMethod "http://127.0.0.1:47821/v1/search?q=orçamento" -Headers $h
```

### Busca

- Ignora acentos e maiúsculas ("reuniao" encontra "Reunião").
- **Todas** as palavras precisam aparecer, no título, nas etiquetas ou no conteúdo.
- Pontuação por palavra: título vale 10, etiqueta 5 e conteúdo 1. O desempate é pela página mais recente.
- O texto extraído fica em cache por página e só é refeito quando o conteúdo do arquivo muda.

### Extração de texto (`text-extract.cjs`)

- Percorre os blocos do BlockNote recursivamente (`children`), com recuo de dois espaços por nível.
- Prefixos dão estrutura ao texto: `#` em títulos, `-` em listas, `[ ]`/`[x]` em checklists e `>` em citações e
  toggles.
- Links trazem o texto visível. Tabelas viram linhas `A | B`. Blocos de mídia contribuem com a legenda ou o nome
  do arquivo.
- Em páginas-canvas, entram os textos não apagados do desenho do Excalidraw e também o texto guardado da página.
- Dados inválidos ou desconhecidos são ignorados, nunca geram erro.

## MCP

- Transporte **Streamable HTTP sem estado**: `POST /mcp` com JSON-RPC 2.0 e respostas em `application/json`.
  Notificações recebem `202`, e `GET /mcp` recebe `405` (não há stream SSE).
- Versões do protocolo: `2025-06-18` (padrão), `2025-03-26` e `2024-11-05`.
- Ferramentas de leitura: `slash_workspace`, `slash_list_documents`, `slash_get_document`, `slash_search`,
  `slash_list_tasks`, `slash_list_events`, `slash_journal`, `slash_list_tags` e `slash_list_folders`.
- Ferramentas de escrita (só aparecem com "Permitir escrita"): `slash_create_document`, `slash_update_document`,
  `slash_append_to_document` e `slash_replace_document_content` (marcada com `destructiveHint: true`).
  As instruções do servidor pedem ao agente que leia a página antes de escrever e que prefira acrescentar.
- Cada resultado vem em `structuredContent` (objeto) e também como texto JSON em `content`.
- Argumentos inválidos e páginas não encontradas voltam com `isError: true` e mensagem clara, para o agente
  conseguir corrigir a chamada.

### Configurar um cliente MCP

**HTTP** (clientes que aceitam servidor remoto com cabeçalhos):

```json
{
  "mcpServers": {
    "slash": {
      "type": "http",
      "url": "http://127.0.0.1:47821/mcp",
      "headers": { "Authorization": "Bearer slc_..." }
    }
  }
}
```

**stdio** (clientes que só iniciam processos). A ponte apenas repassa as mensagens para o app aberto:

```json
{
  "mcpServers": {
    "slash": {
      "command": "node",
      "args": ["C:/caminho/para/slash/electron/connect/mcp-stdio.cjs"],
      "env": { "SLASH_CONNECT_TOKEN": "slc_...", "SLASH_CONNECT_PORT": "47821" }
    }
  }
}
```

No app instalado, sem Node, use o próprio executável do Slash como runtime:
`"command": "C:/.../Slash/Slash.exe"`,
`"args": ["C:/.../Slash/resources/app.asar/electron/connect/mcp-stdio.cjs"]`, com
`"ELECTRON_RUN_AS_NODE": "1"` no `env`.

O token deve ficar só na configuração do cliente, nunca em arquivos versionados.

## Escrita

### Fluxo

```
Alter ──HTTP/MCP──▶ services.cjs (valida: permissão, visibilidade, tamanho, Markdown → blocos)
                         │ dispatch(comando)
                         ▼
               main.cjs ──IPC "connect:command"──▶ janela: ConnectBridge → lib/connect-commands.ts
                                                        │ confere de novo contra o estado em memória
                                                        │ aplica pelos stores (useDocuments, page-content)
               main.cjs ◀──IPC "connect:command-result"─┘ (só a janela que recebeu pode responder)
                         │
                         ▼
               services.cjs lê a página de novo e devolve o resultado já gravado
```

- Os comandos são aplicados um por vez, na ordem de chegada. Se a janela não responder em 15 s, a API devolve
  `504 timeout`. Nesse caso a alteração ainda pode ser aplicada depois, então confira com uma leitura antes de
  repetir.
- Sem janela aberta, com o app ainda carregando ou com o armazenamento bloqueado (falha de leitura ao abrir),
  a resposta é `503 app_unavailable`.
- O conteúdo da página é gravado com confirmação do disco (`writePageContentNow`): a API só responde depois da
  gravação.
- Cada escrita mostra um aviso na tela ("Slash Connect escreveu na página …"). O status nas Configurações
  conta as escritas.

### Regras

- Só páginas visíveis (mesma regra da leitura) recebem escrita, e só páginas visíveis podem ser página-pai.
- Páginas-canvas não recebem texto (`409 unsupported`).
- Não existe operação de apagar ou arquivar.
- Limites: título de até 300 caracteres (quebras de linha viram espaço), conteúdo de até 256 KB e ícone de um emoji.
- Acrescentar: o que está sendo digitado é gravado antes, o parágrafo vazio do fim é removido e o conteúdo novo
  entra no fim.
- Substituir troca todo o conteúdo. A versão anterior fica no `pages/<id>.json.bak` só até a próxima gravação da
  página.

### Página aberta no editor

Se a página alterada estiver aberta, o editor é recriado com o conteúdo novo (`contentRevisions` no `useUi`). O que
foi digitado antes da escrita é preservado. Algo digitado no exato instante da gravação (uma janela de ~300 ms)
pode se perder, e o cursor volta ao início.

### Markdown aceito (`markdown.cjs`)

Títulos `#` a `######`, parágrafos, listas `-`/`*`/`+`, `1.`, tarefas `- [ ]`/`- [x]`, aninhamento por recuo
(2 espaços ou tab), citações `>`, divisor `---` e blocos de código com linguagem. No texto: `**negrito**`,
`*itálico*`, `~~riscado~~`, `` `código` `` e `[links](https://...)`. Links só com `http(s):` ou `mailto:`.
Texto sem marcação vira parágrafos.

## Configurações (interface)

**Configurações → Slash Connect**:

- interruptor para ligar e desligar (a escolha é guardada e o servidor sobe junto com o app);
- interruptor **Permitir escrita**, que pede confirmação ao ligar;
- status: ativo, endereço, número de requisições, horário do último acesso e erros (ex.: porta ocupada);
- token: mostrar/esconder, copiar e gerar novo;
- endereço MCP para configurar clientes.

IPC usado pela interface: `connect:status`, `connect:set-enabled`, `connect:set-allow-writes`, `connect:get-token`
e `connect:regenerate-token`. Para a escrita, `connect:command` vai para a janela e `connect:command-result` volta. Tudo fica exposto em `window.slash.connect`, com tipos em `src/types/slash.d.ts`.

## Testes

```bash
npm test   # node --test tests/
```

| Arquivo | Cobre |
| --- | --- |
| `tests/connect/text-extract.test.cjs` | inline, links, aninhamento, tabelas, mídia, código, canvas, dados inválidos |
| `tests/connect/services.test.cjs` | visibilidade (arquivadas, protegidas, subpáginas, diário), filtros, paginação, busca, tarefas, eventos, legado, JSON corrompido, cache, não leitura das configurações |
| `tests/connect/http-mcp.test.cjs` | token, Host, Origin, somente leitura, rotas, MCP (initialize, notificação, lote, erros), equivalência REST × MCP, ponte stdio |
| `tests/connect/manager.test.cjs` | desligado por padrão, liga/desliga, token cifrado e persistente, troca de token, porta ocupada, preservação do `config.json`, permissão de escrita, erros vindos da janela |
| `tests/connect/markdown.test.cjs` | estilos inline (aninhados, escape), links seguros, todos os tipos de bloco, aninhamento por recuo, ids |
| `tests/connect/writes.test.cjs` | escrita desligada, criar/renomear/acrescentar/substituir, validações, páginas escondidas e canvas, ausência de apagar |

## Limites atuais e próximos passos

- A escrita cobre só páginas. Tarefas, eventos, pastas e etiquetas continuam somente leitura.
- Sem desfazer específico para escritas do agente; o histórico é só o `.bak` da última gravação.
- A busca lê o conteúdo de todas as páginas visíveis a cada consulta (com cache de extração). Para workspaces muito
  grandes, o próximo passo é um índice invertido incremental.
- O servidor só funciona com o Slash aberto.
- Sem chat, LLM ou envio de dados a serviços externos.
