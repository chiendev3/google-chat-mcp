// Browser login: loopback redirect + PKCE. One login at a time per process; repeated requests
// while a login is pending reuse it instead of opening more browser tabs.
// Never writes to stdout, because the MCP stdio server shares this module.
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { OAUTH_SCOPES, exchangeAuthorizationCode, loadOAuthClient } from "./oauth-token-store.js";

const LOGIN_TIMEOUT_MS = 5 * 60_000;

export interface PendingLogin {
  authUrl: string;
  /** Resolves when the refresh token is saved; rejects on error, mismatch, or timeout. */
  done: Promise<void>;
}

let pending: PendingLogin | undefined;

/** Opens a URL in the default browser. GCHAT_NO_BROWSER=1 disables it (headless use, tests). */
export function openBrowser(url: string): void {
  if (process.env.GCHAT_NO_BROWSER === "1") return;
  const [cmd, args] =
    process.platform === "win32" ? ["rundll32", ["url.dll,FileProtocolHandler", url]] :
    process.platform === "darwin" ? ["open", [url]] :
    ["xdg-open", [url]];
  spawn(cmd, args, { stdio: "ignore", detached: true }).on("error", () => undefined).unref();
}

/** Starts a login (or returns the one in progress) and opens the Google consent page. */
export async function startBrowserLogin(options: { openBrowser?: boolean } = {}): Promise<PendingLogin> {
  if (pending) return pending;
  const client = loadOAuthClient(); // throws a ConfigError with setup steps when missing
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const state = randomBytes(16).toString("base64url");

  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const redirectUri = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  authUrl.search = new URLSearchParams({
    client_id: client.clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: OAUTH_SCOPES.join(" "),
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
    access_type: "offline",
    prompt: "consent"
  }).toString();

  const done = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Google login timed out after 5 minutes.")), LOGIN_TIMEOUT_MS);
    server.on("request", (req, res) => {
      const params = new URL(req.url ?? "/", redirectUri).searchParams;
      if (!params.has("code") && !params.has("error")) {
        res.writeHead(404).end();
        return;
      }
      const reply = (ok: boolean, message: string) => {
        res.writeHead(ok ? 200 : 400, { "Content-Type": "text/plain; charset=utf-8" }).end(message);
        clearTimeout(timer);
      };
      if (params.get("state") !== state) {
        reply(false, "State mismatch. Close this tab and start the login again.");
        reject(new Error("OAuth state mismatch."));
      } else if (params.get("error")) {
        reply(false, `Login failed: ${params.get("error")}`);
        reject(new Error(`Google login failed: ${params.get("error")}`));
      } else {
        exchangeAuthorizationCode(params.get("code")!, verifier, redirectUri).then(
          () => { reply(true, "Google Chat MCP login complete. You can close this tab."); resolve(); },
          (error: unknown) => { reply(false, "Token exchange failed."); reject(error); }
        );
      }
    });
  }).finally(() => {
    server.close();
    pending = undefined;
  });
  done.catch((error: unknown) => console.error(error)); // avoid unhandled rejection when nobody awaits

  pending = { authUrl: authUrl.toString(), done };
  if (options.openBrowser !== false) openBrowser(pending.authUrl);
  return pending;
}

/** Waits for a login up to `ms`; returns true when it completed, false when still pending. */
export async function waitForLogin(login: PendingLogin, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), ms); });
  try {
    return await Promise.race([login.done.then(() => true as const), timeout]);
  } finally {
    clearTimeout(timer);
  }
}
