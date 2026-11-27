# Google setup and troubleshooting

Everything here is done once per Google account. Webhooks (bot mode) need only step 1; reading messages,
searching, and sending as yourself need the OAuth steps 2–7.

> Google Chat API works only with **Google Workspace** accounts (company/school), not personal @gmail.com.

## 1. Webhook (bot mode, no Google Cloud needed)

1. Open the space in Google Chat (chat.google.com or Gmail → Chat).
2. Click the space name at the top → **Apps & integrations** → **Webhooks** → **Add webhook**.
3. Give it a name (shown as the sender) and optional avatar URL → **Save**.
4. Copy the URL (`https://chat.googleapis.com/v1/spaces/.../messages?key=...&token=...`). It is a secret:
   anyone with it can post into the space.
5. Run `gchat-add-webhook` (or ask Claude "thêm webhook"), paste a short name and the URL in the browser form.

Webhooks only post into spaces (not DMs) and cannot read. If **Webhooks** is missing from the menu, your
Workspace admin has disabled them.

## 2. Google Cloud project

1. Open <https://console.cloud.google.com/> with the Workspace account you will use.
2. Project picker (top bar) → **New project** → name it (e.g. `google-chat-mcp`) → **Create**, then select it.

## 3. Enable the Google Chat API

**APIs & Services → Library** → search **Google Chat API** → **Enable**.

## 4. Configure the Chat app (required to send as yourself)

**APIs & Services → Enabled APIs → Google Chat API → Configuration** tab:

- App name, Avatar URL (any https image), Description: fill in.
- Leave interactive features off unless you need them → **Save**.

Reading and searching work without this step; `gchat_send_message` with `as: "me"` does not.

## 5. OAuth consent screen (Google Auth Platform)

1. **Google Auth Platform → Branding**: app name, user support email, developer email → **Save**.
2. **Audience**:
   - **Internal** (recommended for Workspace): only people in your organization, no verification, tokens do not expire weekly.
   - **External**: add your account under **Test users**. While the app is in *Testing*, Google expires the
     login after **7 days**; the server then opens the login page again automatically.
3. **Data Access → Add or remove scopes**, add:
   - `https://www.googleapis.com/auth/chat.messages.create`
   - `https://www.googleapis.com/auth/chat.spaces.readonly`
   - `https://www.googleapis.com/auth/chat.messages.readonly`

   → **Update** → **Save**.

## 6. OAuth client (Desktop app)

1. **Google Auth Platform → Clients → Create client**.
2. Application type: **Desktop app** (not Web application), name it → **Create**.
3. **Download JSON** and save it as:
   - Windows: `C:\Users\<you>\.google-chat-mcp\oauth-client.json`
   - macOS/Linux: `~/.google-chat-mcp/oauth-client.json`

   The file must contain an `"installed"` block. Keep it private.

## 7. Log in

Run `gchat-login` (or ask Claude to call `gchat_login`). The browser opens Google's consent page:

1. Choose the Workspace account.
2. External/Testing apps show "Google hasn't verified this app" → **Continue**.
3. **Tick every permission** on the consent screen → **Continue**.
4. The tab shows "Google Chat MCP login complete". The refresh token is saved in `~/.google-chat-mcp/token.json`.

When the login later expires or is revoked, the server opens this page again by itself; just log in.

## 8. Google's official Chat MCP (optional)

Separate from this server. Needs a **Web application** client with "Use this client for an AI-powered agent"
ticked, redirect URI `http://localhost:8765/callback`, the Chat MCP API enabled, then `gchat-connect-official`
run in your own terminal. See the README section "Google's official Chat MCP server".

---

## Troubleshooting

Only token problems open the Google login page automatically: no login yet, login expired or revoked,
a missing permission, or a token Google rejects (HTTP 401, retried once first). Every other problem returns
an error message and nothing is retried silently; find it below. A recipient that is not certain is never
guessed: you get the list of possible matches and nothing is sent.

| Symptom / message | Cause | Fix |
|---|---|---|
| `gchat-login` / `gchat-add-webhook` "is not recognized" | Commands not linked, or you switched Node version (nvm) | Re-run the installer, or `npm link` in `~/mcp-servers/google-chat-mcp` |
| "running scripts is disabled on this system" (Windows) | PowerShell ExecutionPolicy blocks `.ps1` shims | Use `gchat-login.cmd`, or `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` |
| `google-chat` missing in Claude Code `/mcp` | Not registered, or Claude Code not restarted | `claude mcp get google-chat`; re-run installer; restart Claude Code |
| "OAuth is not set up: …oauth-client.json is missing" | Step 6 not done | Download the Desktop client JSON to that path |
| "…is a Web application client; gchat-login needs a Desktop app client" | Wrong client type | Create a **Desktop app** client (step 6) |
| "…has no installed.client_id / client_secret" | Edited/partial JSON | Download the client JSON again |
| "Google rejected the OAuth client (invalid_client) …" | Client deleted, or JSON from another project | Download the current Desktop client JSON; check the project |
| Browser: "Error 400: redirect_uri_mismatch" | Web client used for `gchat-login` | Use a Desktop app client |
| Browser: "Error 403: access_denied" / "has not completed the Google verification process" | External app in Testing and your account is not a test user | Add yourself under **Audience → Test users**, or switch to Internal |
| Browser: "admin_policy_enforced" / "blocked by your administrator" | Workspace admin blocks unverified apps | Ask the admin to trust this OAuth client ID (Admin console → Security → API controls → App access control) |
| Login page opens again after every login | You unticked a permission on the consent screen | Log in again and tick **all** permissions |
| Login page opens again every ~7 days | External app in Testing mode | Use an Internal audience (Workspace), or publish the app |
| "Google login timed out after 5 minutes" | Consent not finished in time | Call `gchat_login` again and finish in the browser |
| HTTP 403 "Google Chat API has not been used in project … or it is disabled" | API not enabled in this project | Step 3 |
| HTTP 403/404 "Google Chat app not found" when sending | Chat app not configured | Step 4 |
| HTTP 403 "Permission denied" for a space | Your account is not a member, or the space blocks apps | Join the space or pick another |
| "No 1:1 DM exists with …" | `findDirectMessage` only finds existing DMs | Open a DM with that person in Google Chat once, then retry |
| "… is not a saved name or a space I can verify" | A bare space ID that Google does not show to your account | Paste the Chat link of the space instead (or `spaces/<id>`) |
| "… is already saved as a webhook / space / person" | Names are unique across all saved targets | Pick another name |
| "The webhook URL lost its '&token=...' part" | A shell cut the URL at `&` when passed as an argument | Run `gchat-add-webhook` without arguments and paste it in the form |
| "The Google login did not grant …" | A permission was unticked on the consent screen | `gchat_login` again and tick every permission |
| HTTP 404 "Not found" for a space | Wrong/old space ID, or saved name points to a deleted space | `gchat_list_spaces`, then `gchat_save` again |
| HTTP 429 "Rate limited" | Too many calls | Wait a few seconds |
| Webhook HTTP 401/403/404 | Webhook deleted, regenerated, or webhooks disabled by admin | Create a new webhook and `gchat-add-webhook` it under the same name |
| "…is not an exact saved name; possible matches: …" | Recipient unclear; nothing was sent | Use the exact saved name (`gchat_list_saved`) or save it with `gchat_save` |
| "No saved target matches …" | Name not saved and not an email/link; nothing was sent | `gchat_save` with the email or the space link |
| "Bot mode (webhooks) cannot send direct messages" | Webhooks post only into spaces | Use `as: "me"` |
| "No saved webhook posts to spaces/…" | `as: "bot"` but no webhook for that space | `gchat-add-webhook` for that space, or `as: "me"` |
| Send "timed out … may have been sent" | Network slow; the message may exist | Check with `gchat_list_messages` before resending |
| Markdown shows raw `**` / `#` | Markdown not rendered for that route | Send with `format: "chat"` (Chat syntax `*bold*`) |
| `gchat-connect-official`: port 8765 busy | Another app uses the port | `GCHAT_OFFICIAL_CALLBACK_PORT=<port>` and update the redirect URI to match |

### Logs and manual checks

- Server logs go to stderr; in Claude Code run `claude --debug` to see MCP server output.
- Talk to the server directly without Claude:
  `npx @modelcontextprotocol/inspector --cli node ~/mcp-servers/google-chat-mcp/lib/index.js --method tools/list`
- Check saved state: `gchat_list_saved` (shows webhooks, spaces, people and `oauth_logged_in`).
- Start over with OAuth: delete `~/.google-chat-mcp/token.json`, then `gchat-login`.
- Revoke the app's access: <https://myaccount.google.com/permissions>.
