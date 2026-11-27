# google-chat-mcp

MCP server (stdio, TypeScript) to **send and read Google Chat messages** from Claude Code or any MCP client.
Two ways to post: **incoming webhooks** (no Google Cloud setup) and **user OAuth** (post as yourself, read messages, DMs).

## Install (auto)

Windows (PowerShell):

```powershell
irm https://raw.githubusercontent.com/chiendev3/google-chat-mcp/main/install.ps1 | iex
```

macOS / Linux:

```bash
curl -fsSL https://raw.githubusercontent.com/chiendev3/google-chat-mcp/main/install.sh | bash
```

The script clones to `~/mcp-servers/google-chat-mcp`, runs `npm ci` + compile, links the `gchat-login` and
`gchat-add-webhook` commands, and registers the server in Claude Code at **user scope** (available in every project).
Re-run it to update. Requirements: git, Node.js >= 20, Claude Code CLI (optional; otherwise register manually).

Manual registration: `claude mcp add --scope user google-chat -- node ~/mcp-servers/google-chat-mcp/lib/index.js`

## Configure

All config lives in `~/.google-chat-mcp/` (override with `GCHAT_MCP_HOME`). Nothing secret is stored in this repo.

| File | Purpose |
|---|---|
| `webhooks.json` | `{ "<name>": "<webhook URL>" }`, written by `gchat-add-webhook` |
| `oauth-client.json` | OAuth **Desktop app** client JSON from Google Cloud Console |
| `token.json` | Refresh token, written by `gchat-login` |

**Webhook:** in a Chat space, *Apps & integrations → Webhooks → Add webhook*, copy the URL, then run
`gchat-add-webhook` (opens a local browser form; the URL never goes through chat or shell history).
Or `gchat-add-webhook <name> <url>`.

**OAuth (optional):** in Google Cloud Console enable the Google Chat API, configure the Chat app, create an OAuth
client of type *Desktop app*, save its JSON as `~/.google-chat-mcp/oauth-client.json`, then run `gchat-login`.
Scopes: `chat.messages.create`, `chat.spaces.readonly`, `chat.messages.readonly`. If no valid login exists, the
server opens the Google login page automatically (at startup and when a tool needs it). Prefer an *Internal*
consent screen; *External + Testing* refresh tokens expire after 7 days.

| Env var | Effect |
|---|---|
| `GCHAT_MCP_HOME` | Config directory (default `~/.google-chat-mcp`) |
| `GCHAT_AUTO_LOGIN=0` | Do not open the login page at server startup |
| `GCHAT_NO_BROWSER=1` | Never open a browser (headless); tools return the URL instead |

## Tools

| Tool | Auth | Description |
|---|---|---|
| `gchat_send_message` | webhook or OAuth | Send text to exactly one of `webhook` (name), `space` (`spaces/...`), `user_email` (existing DM); optional `thread_key` / `thread_name` |
| `gchat_list_messages` | OAuth | Read a space or DM, newest first; `after` / `before` / `thread_name` filters; page older with `before = next_before` |
| `gchat_list_spaces` | OAuth | List spaces, group chats, DMs (paginated) |
| `gchat_list_webhooks` | none | Configured webhook names + target space (URLs never returned) and login status |
| `gchat_login` | none | Open Google login and wait; `force=true` to re-login |
| `gchat_add_webhook` | none | Open the add-webhook browser form and wait for the user |

## Develop

```bash
npm ci
npm test        # compiles, then runs node:test suites against the server via an MCP client (Google is stubbed)
npm run compile # output in lib/
```

Source layout: `src/index.ts` (stdio entry), `src/build-google-chat-server.ts` (server factory),
`src/tools/*` (one file per tool group), `src/chat-api-client.ts`, `src/oauth-*.ts`, `src/add-webhook-*.ts`.
