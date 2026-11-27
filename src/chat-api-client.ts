// HTTP calls to Google Chat: the REST API with user OAuth, and incoming webhooks.
import type { ApiMessage } from "./chat-message-mapper.js";
import { getAccessToken } from "./oauth-token-store.js";

const CHAT_API_BASE = "https://chat.googleapis.com/v1";
const REQUEST_TIMEOUT_MS = 30_000;

export class ChatApiError extends Error {
  constructor(readonly status: number, readonly detail: string) {
    super(`Google Chat HTTP ${status}: ${detail.slice(0, 300)}`);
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

/**
 * Authenticated Chat REST call; `path` is relative to /v1, e.g. "spaces/AAA/messages".
 * Throws LoginRequiredError when the user must log in (handled by tool-results.ts).
 */
export async function chatApiRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = await getAccessToken();
  return sendJson<T>(`${CHAT_API_BASE}/${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, ...init.headers }
  });
}

/** Posts to an incoming webhook URL; extra query params (thread reply option) are merged in. */
export async function postToWebhook(webhookUrl: string, body: unknown, query: Record<string, string> = {}): Promise<ApiMessage> {
  const url = new URL(webhookUrl);
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  return sendJson<ApiMessage>(url.toString(), { method: "POST", body: JSON.stringify(body) });
}
