// HTTP calls to Google Chat: the REST API with user OAuth, and incoming webhooks.
import type { ApiMessage } from "./chat-message-mapper.js";
import { LoginRequiredError, getAccessToken } from "./oauth-token-store.js";

const CHAT_API_BASE = "https://chat.googleapis.com/v1";
const REQUEST_TIMEOUT_MS = 30_000;

export type ChatRoute = "api" | "webhook";

export class ChatApiError extends Error {
  constructor(readonly status: number, readonly detail: string, readonly route: ChatRoute) {
    super(`Google Chat HTTP ${status} (${route}): ${detail.slice(0, 300)}`);
  }
}

async function sendJson<T>(url: string, init: RequestInit, route: ChatRoute): Promise<T> {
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
    throw new ChatApiError(response.status, detail, route);
  }
  try {
    return (text ? JSON.parse(text) : {}) as T;
  } catch {
    // The request succeeded (2xx); an unexpected body must not look like a failure, or a retry would duplicate a send.
    return {} as T;
  }
}

const isScopeError = (error: ChatApiError) => error.status === 403 && /scope/i.test(error.detail);

/**
 * Authenticated Chat REST call; `path` is relative to /v1, e.g. "spaces/AAA/messages".
 * Token problems become LoginRequiredError (tool-results.ts opens the Google login page): a 401 is
 * retried once with a refreshed token first; a 403 about scopes means the login lacks a permission.
 */
export async function chatApiRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const call = (token: string) =>
    sendJson<T>(`${CHAT_API_BASE}/${path}`, { ...init, headers: { Authorization: `Bearer ${token}`, ...init.headers } }, "api");
  try {
    try {
      return await call(await getAccessToken());
    } catch (error) {
      if (!(error instanceof ChatApiError && error.status === 401)) throw error;
      return await call(await getAccessToken({ forceRefresh: true }));
    }
  } catch (error) {
    if (error instanceof ChatApiError && error.status === 401) throw new LoginRequiredError("Google rejected the saved login (HTTP 401).");
    if (error instanceof ChatApiError && isScopeError(error)) throw new LoginRequiredError("the saved login lacks a permission Google requires.");
    throw error;
  }
}

/** Posts to an incoming webhook URL; extra query params (thread reply option) are merged in. */
export async function postToWebhook(webhookUrl: string, body: unknown, query: Record<string, string> = {}): Promise<ApiMessage> {
  const url = new URL(webhookUrl);
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  return sendJson<ApiMessage>(url.toString(), { method: "POST", body: JSON.stringify(body) }, "webhook");
}
