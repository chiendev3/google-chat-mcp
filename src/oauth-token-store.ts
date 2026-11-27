// User OAuth for the Google Chat API: client loading, code exchange, and access-token refresh.
// Any state that needs a fresh browser login (no token, missing scopes, revoked grant) raises
// LoginRequiredError; tool-results.ts turns it into "login page opened, retry".
import { existsSync, rmSync } from "node:fs";
import { ConfigError, OAUTH_CLIENT_FILE, TOKEN_FILE, readJsonFile, writePrivateJson } from "./config-paths-and-webhooks.js";

export const OAUTH_SCOPES = [
  "https://www.googleapis.com/auth/chat.messages.create",
  "https://www.googleapis.com/auth/chat.spaces.readonly",
  "https://www.googleapis.com/auth/chat.messages.readonly"
];
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const TOKEN_REQUEST_TIMEOUT_MS = 30_000;
const REFRESH_MARGIN_MS = 60_000;

interface OAuthClient {
  clientId: string;
  clientSecret: string;
}

interface StoredToken {
  refresh_token: string;
  access_token?: string;
  expiry_date?: number;
  /** Space-separated scopes Google granted; used to detect logins made before a scope was added. */
  scope?: string;
}

/** The user must (re)do the browser login. */
export class LoginRequiredError extends ConfigError {
  constructor(reason: string) {
    super(`Google login required: ${reason}`);
  }
}

export const isOAuthClientConfigured = () => existsSync(OAUTH_CLIENT_FILE);

/**
 * Reads the "Desktop app" client JSON exactly as Google Cloud Console downloads it. Web clients are
 * rejected: their redirect URIs are fixed, but the loopback login uses a random port.
 */
export function loadOAuthClient(): OAuthClient {
  if (!isOAuthClientConfigured()) {
    throw new ConfigError(
      `OAuth is not set up: ${OAUTH_CLIENT_FILE} is missing. Ask the user to download a Desktop OAuth client JSON ` +
        "from Google Cloud Console (Google Chat API enabled) to that path. Webhook sending works without OAuth."
    );
  }
  const raw = readJsonFile(OAUTH_CLIENT_FILE) as Record<string, Record<string, unknown> | undefined>;
  if (!raw.installed && raw.web) {
    throw new ConfigError(`${OAUTH_CLIENT_FILE} is a Web application client; gchat-login needs a "Desktop app" client.`);
  }
  const entry = raw.installed;
  if (typeof entry?.client_id !== "string" || typeof entry.client_secret !== "string") {
    throw new ConfigError(`${OAUTH_CLIENT_FILE} has no installed.client_id / client_secret.`);
  }
  return { clientId: entry.client_id, clientSecret: entry.client_secret };
}

async function postTokenEndpoint(params: Record<string, string>): Promise<Record<string, unknown>> {
  const response = await fetch(TOKEN_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
    signal: AbortSignal.timeout(TOKEN_REQUEST_TIMEOUT_MS)
  });
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    if (body.error === "invalid_grant") {
      // The refresh token is dead: drop it so status checks stop reporting a usable login.
      rmSync(TOKEN_FILE, { force: true });
      throw new LoginRequiredError("the saved login was revoked or expired.");
    }
    throw new ConfigError(`Google OAuth token request failed (${String(body.error ?? response.status)}).`);
  }
  return body;
}

/** Builds the stored token from a token-endpoint response, keeping values Google omitted on refresh. */
function tokenFromResponse(body: Record<string, unknown>, previous?: StoredToken): StoredToken {
  const refreshToken = typeof body.refresh_token === "string" ? body.refresh_token : previous?.refresh_token;
  if (!refreshToken) {
    throw new ConfigError("Google returned no refresh token. Remove the app at myaccount.google.com/permissions and retry.");
  }
  return {
    refresh_token: refreshToken,
    access_token: String(body.access_token),
    expiry_date: Date.now() + Number(body.expires_in ?? 0) * 1000,
    scope: typeof body.scope === "string" ? body.scope : previous?.scope
  };
}

function missingScopes(token: StoredToken): string[] {
  const granted = new Set((token.scope ?? "").split(" "));
  return OAUTH_SCOPES.filter((s) => !granted.has(s));
}

/** Reads the saved token, or raises LoginRequiredError when it is absent or lacks a scope. */
function loadUsableToken(): StoredToken {
  if (!existsSync(TOKEN_FILE)) throw new LoginRequiredError("no saved login yet.");
  const token = readJsonFile(TOKEN_FILE) as StoredToken;
  if (typeof token.refresh_token !== "string") throw new LoginRequiredError("the saved login has no refresh token.");
  const missing = missingScopes(token);
  if (missing.length) {
    throw new LoginRequiredError(`the saved login lacks ${missing.map((s) => s.split("/").pop()).join(", ")}.`);
  }
  return token;
}

/** True when a saved login exists with every required scope (does not contact Google). */
export function hasUsableLogin(): boolean {
  try {
    loadUsableToken();
    return true;
  } catch {
    return false;
  }
}

/** Exchanges an authorization code (PKCE) and persists the refresh token. */
export async function exchangeAuthorizationCode(code: string, verifier: string, redirectUri: string): Promise<void> {
  const client = loadOAuthClient();
  const body = await postTokenEndpoint({
    grant_type: "authorization_code",
    code,
    code_verifier: verifier,
    redirect_uri: redirectUri,
    client_id: client.clientId,
    client_secret: client.clientSecret
  });
  writePrivateJson(TOKEN_FILE, tokenFromResponse(body));
}

/** In-flight refresh shared by concurrent tool calls, so an expired token is refreshed once. */
let refreshing: Promise<string> | undefined;

async function refreshAccessToken(token: StoredToken): Promise<string> {
  const client = loadOAuthClient();
  const body = await postTokenEndpoint({
    grant_type: "refresh_token",
    refresh_token: token.refresh_token,
    client_id: client.clientId,
    client_secret: client.clientSecret
  });
  const refreshed = tokenFromResponse(body, token);
  writePrivateJson(TOKEN_FILE, refreshed);
  return refreshed.access_token!;
}

/**
 * Returns a valid access token. token.json is re-read every call because `gchat-login` may rewrite it
 * from another process; the client file is only read when a refresh is needed.
 */
export async function getAccessToken(): Promise<string> {
  const token = loadUsableToken();
  if (token.access_token && token.expiry_date && token.expiry_date - REFRESH_MARGIN_MS > Date.now()) {
    return token.access_token;
  }
  refreshing ??= refreshAccessToken(token).finally(() => { refreshing = undefined; });
  return refreshing;
}
