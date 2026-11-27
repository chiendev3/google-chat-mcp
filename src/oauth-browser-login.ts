// Browser login: loopback redirect + PKCE. One login at a time per process; concurrent requests
// share the login in progress instead of opening more browser tabs.
import { createHash, randomBytes } from "node:crypto";
import { ConfigError } from "./config-paths-and-webhooks.js";
import { openBrowser, singleSession, startLoopbackSession } from "./loopback-browser-session.js";
import { OAUTH_SCOPES, exchangeAuthorizationCode, loadOAuthClient } from "./oauth-token-store.js";

const LOGIN_TIMEOUT_MS = 5 * 60_000;

export interface PendingLogin {
  authUrl: string;
  /** Resolves when the refresh token is saved; rejects on Google error, failed exchange, or timeout. */
  done: Promise<void>;
}

async function createLogin(): Promise<PendingLogin> {
  const client = loadOAuthClient(); // throws a ConfigError with setup steps when missing
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const state = randomBytes(16).toString("base64url");

  // A code can be exchanged once; a reloaded tab or repeated redirect must not exchange it again.
  let handled = false;
  const session = await startLoopbackSession<void>({
    timeoutMs: LOGIN_TIMEOUT_MS,
    timeoutMessage: "Google login timed out after 5 minutes. Call gchat_login to try again.",
    onRequest(req, res, settle) {
      const params = new URL(req.url ?? "/", session.origin).searchParams;
      const reply = (status: number, message: string) =>
        res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8" }).end(message);
      // Requests without our state (stray tabs, other local pages) are ignored, not fatal to the login.
      if (params.get("state") !== state) return reply(404, "Not found.");
      if (handled) return reply(200, "This login was already processed. You can close this tab.");
      if (params.get("error")) {
        handled = true;
        reply(400, `Login failed: ${params.get("error")}`);
        return settle.reject(new ConfigError(`Google login failed (${params.get("error")}). Call gchat_login to try again.`));
      }
      const code = params.get("code");
      if (!code) return reply(400, "Missing authorization code.");
      handled = true;
      exchangeAuthorizationCode(code, verifier, session.origin).then(
        () => { reply(200, "Google Chat MCP login complete. You can close this tab."); settle.resolve(); },
        (error: unknown) => {
          reply(400, error instanceof ConfigError ? error.message : "Token exchange failed. Call gchat_login to try again.");
          settle.reject(error);
        }
      );
    }
  });

  const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  authUrl.search = new URLSearchParams({
    client_id: client.clientId,
    redirect_uri: session.origin,
    response_type: "code",
    scope: OAUTH_SCOPES.join(" "),
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
    access_type: "offline",
    prompt: "consent"
  }).toString();

  openBrowser(authUrl.toString());
  return { authUrl: authUrl.toString(), done: session.done };
}

const logins = singleSession(createLogin);

/** Starts a login (or returns the one in progress) and opens the Google consent page. */
export const startBrowserLogin = logins.start;

/** The login in progress, if any (so gchat_login can wait for it even when token.json looks usable). */
export const activeLogin = logins.active;
