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
| `webhooks.json` | `{ "<name>": "<webhook URL>" }`, written by `gchat-add-webhook` (bot mode) |
| `spaces.json` | `{ "<name>": "spaces/..." }`, written by `gchat_save` |
| `people.json` | `{ "<name>": "email" }`, written by `gchat_save` |
| `oauth-client.json` | OAuth **Desktop app** client JSON from Google Cloud Console |
| `token.json` | Refresh token, written by `gchat-login` |

> **Step-by-step Google setup (webhook, Cloud project, consent screen, OAuth client) and a full
> troubleshooting table: [docs/google-setup-and-troubleshooting.md](docs/google-setup-and-troubleshooting.md).**

**Webhook:** in a Chat space, *Apps & integrations → Webhooks → Add webhook*, copy the URL, then run
`gchat-add-webhook` (opens a local browser form; the URL never goes through chat or shell history).
`gchat-add-webhook <name> <url>` also works, but quote the URL: shells cut it at `&`.

**OAuth (optional):** in Google Cloud Console enable the Google Chat API, configure the Chat app, create an OAuth
client of type *Desktop app*, save its JSON as `~/.google-chat-mcp/oauth-client.json`, then run `gchat-login`
(tick every permission). Scopes: `chat.messages.create`, `chat.spaces.readonly`, `chat.messages.readonly`.
Prefer an *Internal* consent screen; *External + Testing* logins expire after 7 days.

**When the login breaks:** token problems (no login, expired or revoked login, missing permission, token rejected
with HTTP 401) open the Google login page automatically, at startup (after a few seconds) and whenever a tool
needs OAuth; just log in again. Every other error is returned as a message with the fix.

| Env var | Effect |
|---|---|
| `GCHAT_MCP_HOME` | Config directory (default `~/.google-chat-mcp`) |
| `GCHAT_AUTO_LOGIN=0` | Do not open the login page at server startup |
| `GCHAT_NO_BROWSER=1` | Never open a browser (headless); tools return the URL instead |

## Tools

| Tool | Auth | Description |
|---|---|---|
| `gchat_send_message` | webhook or OAuth | Send text. `to` takes the recipient as the user said it: saved webhooks, spaces and people are searched first (exact name, then an accent-insensitive match on whole words, e.g. `team dev` → `team-dev`, `alerts` → `bot-alerts`; anything uncertain, such as `An` vs `anh`, several matches, or an email local part, sends nothing and returns the candidates), then email / `spaces/...` / Chat link. `as: "bot"` sends through the space's saved webhook, `as: "me"` through OAuth. Explicit `webhook` / `space` / `user_email` also accepted; `thread_key` / `thread_name`; `format: "markdown"`. `file`: absolute path to a `.md`/`.markdown`/`.txt` file sent instead of `text`, keeping every line break and blank line (use it for multi-line messages) |
| `gchat_list_messages` | OAuth | Read a space or DM, newest first; `after` / `before` / `thread_name` filters; page older with `before = next_before`; sender includes `display_name` / `email` when Google returns them |
| `gchat_search_messages` | OAuth | Keyword search across all spaces/DMs (`messages:search`) with `space`, `user_email`, `sender` (email, saved name, or `users/<id>`), `after`/`before`, `has_attachment`, `mentions_me` filters |
| `gchat_list_spaces` | OAuth | List spaces, group chats, DMs (paginated) |
| `gchat_save` | none (OAuth for default space names) | Save a space (Chat link, `spaces/...`, or an ID that Google confirms) or a person (email) under a short name; names are unique across webhooks, spaces and people |
| `gchat_list_saved` | none | Saved webhooks (+ space they post to, URLs never returned), spaces, people, and login status |
| `gchat_login` | none | Open Google login and wait; `force=true` to re-login |
| `gchat_add_webhook` | none | Open the add-webhook browser form and wait for the user |

## Google's official Chat MCP server (optional, side by side)

Google runs a hosted Chat MCP server at `https://chatmcp.googleapis.com/mcp/v1` (GA 2026-11-24): search, read,
send, mark read/unread, notification settings. It does not do webhooks, so the two servers complement each other.

Register it in Claude Code with `gchat-connect-official`. **Run it in your own terminal, not through `!` in Claude
Code**, because it needs a terminal to prompt in. The command:

- prints the Google Cloud setup steps: enable `chat.googleapis.com` + `chatmcp.googleapis.com`, create a **Web
  application** OAuth client with *"Use this client for an AI-powered agent"* ticked, add the redirect URIs
  `http://localhost:8765/callback` (Claude Code) and optionally `https://claude.ai/api/mcp/auth_callback` (claude.ai
  connector), and add the six Chat scopes under Data Access;
- asks for the client ID and secret, with the secret hidden (or reads `GCHAT_OFFICIAL_CLIENT_ID` /
  `MCP_CLIENT_SECRET`);
- runs `claude mcp add --transport http --scope user --client-id … --client-secret --callback-port 8765
  google-chat-official https://chatmcp.googleapis.com/mcp/v1`. The secret goes through env only.

Then in Claude Code run `/mcp`, select `google-chat-official` and choose *Authenticate*. Override the port with
`GCHAT_OFFICIAL_CALLBACK_PORT` if 8765 is taken (update the redirect URI to match).

## Develop

```bash
npm ci
npm test        # compiles, then runs node:test suites against the server via an MCP client (Google is stubbed)
npm run compile # output in lib/
```

Source layout: `src/index.ts` (stdio entry), `src/build-google-chat-server.ts` (server factory),
`src/tools/*` (one file per tool group), `src/chat-api-client.ts`, `src/oauth-*.ts`, `src/add-webhook-*.ts`.
