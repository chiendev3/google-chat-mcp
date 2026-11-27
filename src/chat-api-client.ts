// HTTP calls to Google Chat (REST API with user OAuth, and incoming webhooks) plus tool-error mapping.
import type { CallToolResult } from "@modelcontextprotocol/server";
import { ConfigError } from "./config-paths-and-webhooks.js";
import { startBrowserLogin } from "./oauth-browser-login.js";
import { resolvePersonEmail, resolveTargetReference } from "./saved-spaces-and-people-store.js";
import { LoginRequiredError, getAccessToken } from "./oauth-token-store.js";

const CHAT_API_BASE = "https://chat.googleapis.com/v1";
const REQUEST_TIMEOUT_MS = 30_000;

export class ChatApiError extends Error {
  constructor(readonly status: number, readonly detail: string) {
    super(`Google Chat HTTP ${status}: ${detail.slice(0, 300)}`);
  }
}

/** Subset of the Chat API Message resource that callers need. */
export interface ChatMessage {
  name: string;
  createTime?: string;
  thread?: { name?: string };
  space?: { name?: string };
}

/**
 * Gets an access token; when a login is needed, opens the Google login page in the browser
 * and fails with a message telling the model to retry after the user finishes.
 */
async function getAccessTokenOrStartLogin(): Promise<string> {
  try {
    return await getAccessToken();
  } catch (error) {
    if (!(error instanceof LoginRequiredError)) throw error;
    const login = await startBrowserLogin();
    throw new ConfigError(
      `${error.message} Opened the Google login page in the user's browser (if it did not open: ${login.authUrl}). ` +
        "Ask the user to finish login, then retry, or call gchat_login to wait for it."
    );
  }
}

async function sendJson<T>(url: string, init: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: { "Content-Type": "application/json; charset=UTF-8", ...init.headers },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  });
  const text = await response.text();
  if (!response.ok) {
    let detail = text;
    try {
      detail = (JSON.parse(text) as { error?: { message?: string } }).error?.message ?? text;
    } catch {
      /* keep raw body */
    }
    throw new ChatApiError(response.status, detail);
  }
  return (text ? JSON.parse(text) : {}) as T;
}

/** Authenticated Chat REST call; `path` is relative to /v1, e.g. "spaces/AAA/messages". */
export async function chatApiRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = await getAccessTokenOrStartLogin();
  return sendJson<T>(`${CHAT_API_BASE}/${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, ...init.headers }
  });
}

/** Finds the existing 1:1 DM with a person; Chat API accepts an email in users/{id}. */
export async function findDirectMessageSpace(email: string): Promise<string> {
  const query = new URLSearchParams({ name: `users/${email}` });
  return (await chatApiRequest<{ name: string }>(`spaces:findDirectMessage?${query}`)).name;
}

/**
 * Turns a `space` or `user_email` argument into a space resource name. Both accept saved names
 * (searched first, fuzzy), and `space` may also be a saved person, "spaces/X", an ID, or a Chat link.
 */
export async function resolveSpaceName(target: { space?: string; user_email?: string }): Promise<string> {
  if (target.user_email) return findDirectMessageSpace(resolvePersonEmail(target.user_email));
  const resolved = resolveTargetReference(target.space!);
  if (resolved.kind === "person") return findDirectMessageSpace(resolved.email);
  return (resolved as { space: string }).space;
}

/** Posts to an incoming webhook URL; extra query params (thread reply option) are merged in. */
export async function postToWebhook(webhookUrl: string, body: unknown, query: Record<string, string> = {}): Promise<ChatMessage> {
  const url = new URL(webhookUrl);
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  return sendJson<ChatMessage>(url.toString(), { method: "POST", body: JSON.stringify(body) });
}

/** Converts any failure into an actionable `isError` result without leaking URLs or tokens. */
export function toolError(error: unknown): CallToolResult {
  let text = "Error: unexpected failure. Retry once, then report the problem.";
  if (error instanceof ConfigError) {
    text = `Error: ${error.message}`;
  } else if (error instanceof ChatApiError) {
    const hint =
      error.status === 400 ? "Check the space name, thread, and message text." :
      error.status === 401 ? "OAuth token rejected. Call gchat_login with force=true to log in again." :
      error.status === 403 && /scope/i.test(error.detail) ? "The OAuth login lacks a needed scope. Call gchat_login with force=true." :
      error.status === 403 ? "Permission denied: the account or webhook cannot post to this space, or the Chat API is not enabled." :
      error.status === 404 ? "Not found. Use gchat_list_spaces or gchat_list_saved to get a valid target." :
      error.status === 429 ? "Rate limited by Google Chat. Wait a few seconds before retrying." :
      "Google Chat API failed.";
    text = `Error: ${hint} (HTTP ${error.status}: ${error.detail.slice(0, 200)})`;
  } else if (error instanceof Error && error.name === "TimeoutError") {
    text = "Error: Google Chat request timed out. Retry once.";
  }
  console.error(error); // full detail stays in stderr logs
  return { content: [{ type: "text", text }], isError: true };
}
