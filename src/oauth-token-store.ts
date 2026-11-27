// User OAuth for the Google Chat API: client loading, code exchange, and access-token refresh.
// Any state that needs a fresh browser login (no token, missing scopes, revoked grant) raises
// LoginRequiredError so callers can start the browser login flow.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { ConfigError, OAUTH_CLIENT_FILE, TOKEN_FILE, readJsonFile } from "./config-paths-and-webhooks.js";

export const OAUTH_SCOPES = [
  "https://www.googleapis.com/auth/chat.messages.create",
  "https://www.googleapis.com/auth/chat.spaces.readonly",
  "https://www.googleapis.com/auth/chat.messages.readonly"
];
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const REFRESH_MARGIN_MS = 60_000;

export interface OAuthClient {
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

/** The user must (re)do the browser login; `reason` says why. */
export class LoginRequiredError extends ConfigError {
  constructor(readonly reason: string) {
    super(`Google login required: ${reason}`);
  }
}

export function isOAuthClientConfigured(): boolean {
  return existsSync(OAUTH_CLIENT_FILE);
}

/** Reads the "Desktop app" client JSON exactly as Google Cloud Console downloads it. */
export function loadOAuthClient(): OAuthClient {
  if (!existsSync(OAUTH_CLIENT_FILE)) {
    throw new ConfigError(
      `OAuth is not set up: ${OAUTH_CLIENT_FILE} is missing. Ask the user to download a Desktop OAuth client JSON ` +
        "from Google Cloud Console (Google Chat API enabled) to that path. Webhook sending works without OAuth."
    );
  }
  const raw = readJsonFile(OAUTH_CLIENT_FILE) as Record<string, Record<string, string> | undefined>;
  const entry = raw.installed ?? raw.web;
  if (!entry?.client_id || !entry.client_secret) {
    throw new ConfigError(`${OAUTH_CLIENT_FILE} has no installed.client_id / client_secret.`);
  }
  return { clientId: entry.client_id, clientSecret: entry.client_secret };
}

async function postTokenEndpoint(params: Record<string, string>): Promise<Record<string, unknown>> {
  const response = await fetch(TOKEN_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
    signal: AbortSignal.timeout(30_000)
  });
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    if (body.error === "invalid_grant") throw new LoginRequiredError("the saved login was revoked or expired.");
    throw new ConfigError(`Google OAuth token request failed (${String(body.error ?? response.status)}).`);
  }
  return body;
}

function saveToken(token: StoredToken): void {
  mkdirSync(dirname(TOKEN_FILE), { recursive: true });
  writeFileSync(TOKEN_FILE, JSON.stringify(token, null, 2), { encoding: "utf8", mode: 0o600 });
}

function missingScopes(token: StoredToken): string[] {
  const granted = new Set((token.scope ?? "").split(" "));
  return OAUTH_SCOPES.filter((s) => !granted.has(s));
}

/** Reads the saved token, or raises LoginRequiredError when it is absent or lacks a scope. */
function loadUsableToken(): StoredToken {
  if (!existsSync(TOKEN_FILE)) throw new LoginRequiredError("no saved login yet.");
  const token = readJsonFile(TOKEN_FILE) as StoredToken;
  if (!token.refresh_token) throw new LoginRequiredError("the saved login has no refresh token.");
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
  if (typeof body.refresh_token !== "string") {
    throw new ConfigError("Google returned no refresh token. Remove the app at myaccount.google.com/permissions and retry.");
  }
  saveToken({
    refresh_token: body.refresh_token,
    access_token: String(body.access_token),
    expiry_date: Date.now() + Number(body.expires_in ?? 0) * 1000,
    scope: String(body.scope ?? "")
  });
}

/** Returns a valid access token, refreshing and persisting it when close to expiry. */
export async function getAccessToken(): Promise<string> {
  const client = loadOAuthClient();
  const token = loadUsableToken();
  if (token.access_token && token.expiry_date && token.expiry_date - REFRESH_MARGIN_MS > Date.now()) {
    return token.access_token;
  }
  const body = await postTokenEndpoint({
    grant_type: "refresh_token",
    refresh_token: token.refresh_token,
    client_id: client.clientId,
    client_secret: client.clientSecret
  });
  const refreshed: StoredToken = {
    refresh_token: typeof body.refresh_token === "string" ? body.refresh_token : token.refresh_token,
    access_token: String(body.access_token),
    expiry_date: Date.now() + Number(body.expires_in ?? 0) * 1000,
    scope: typeof body.scope === "string" ? body.scope : token.scope
  };
  saveToken(refreshed);
  return refreshed.access_token!;
}
