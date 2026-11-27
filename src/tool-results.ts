// MCP tool result helpers: one success shape, one error mapper, and a wrapper for handlers.
// Error text never includes webhook URLs or tokens; full details go to stderr only.
import type { CallToolResult } from "@modelcontextprotocol/server";
import { ChatApiError } from "./chat-api-client.js";
import { ConfigError } from "./config-paths-and-webhooks.js";
import { startBrowserLogin } from "./oauth-browser-login.js";
import { LoginRequiredError } from "./oauth-token-store.js";

/** Structured output plus the same JSON as text, for clients that ignore structuredContent. */
export function toolResult<T extends Record<string, unknown>>(output: T): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(output) }], structuredContent: output };
}

const errorResult = (message: string): CallToolResult => ({ content: [{ type: "text", text: `Error: ${message}` }], isError: true });

// Token problems never reach these tables: chatApiRequest turns them into LoginRequiredError.
const API_HINTS: Record<number, string> = {
  400: "Check the space name, thread, and message text.",
  403: "Permission denied: the account is not a member of this space, the Chat API is not enabled, or the Chat app is not configured (see README troubleshooting).",
  404: "Not found. Use gchat_list_spaces or gchat_list_saved to get a valid target.",
  429: "Rate limited by Google Chat. Wait a few seconds before retrying."
};
const WEBHOOK_HINTS: Record<number, string> = {
  400: "The webhook rejected the message; check the text and thread.",
  401: "The webhook was rejected: it was deleted or regenerated. Ask the user to add it again with gchat_add_webhook.",
  403: "The webhook was rejected: it was deleted, or webhooks are disabled for this space. Ask the user to add it again with gchat_add_webhook.",
  404: "The webhook's space no longer exists or the webhook was deleted. Ask the user to add it again with gchat_add_webhook.",
  429: "Rate limited by Google Chat. Wait a few seconds before retrying."
};

/**
 * Maps any failure to an actionable `isError` result. Only token problems (LoginRequiredError: no login,
 * expired/revoked login, missing permission, rejected token) open the Google login page in the user's
 * browser; every other failure is reported as a message.
 */
export async function toolError(error: unknown): Promise<CallToolResult> {
  if (error instanceof LoginRequiredError) {
    try {
      const login = await startBrowserLogin();
      return errorResult(
        `${error.message} Opened the Google login page in the user's browser (if it did not open: ${login.authUrl}). ` +
          "Ask the user to finish login, then retry, or call gchat_login to wait for it."
      );
    } catch (setupError) {
      return toolError(setupError); // e.g. no OAuth client file: return its setup instructions
    }
  }
  if (error instanceof ConfigError) return errorResult(error.message);
  console.error(error); // unexpected or upstream failures: full detail stays in stderr logs
  if (error instanceof ChatApiError) {
    const hint = (error.route === "webhook" ? WEBHOOK_HINTS : API_HINTS)[error.status] ?? "Google Chat failed; retry later.";
    return errorResult(`${hint} (HTTP ${error.status}: ${error.detail.slice(0, 200)})`);
  }
  if (error instanceof Error && error.name === "TimeoutError") return errorResult("Google Chat request timed out. Retry once.");
  return errorResult("unexpected failure. Retry once, then report the problem.");
}

/** Runs a handler that returns structured output or throws; ConfigError messages reach the model as-is. */
export async function runTool<T extends Record<string, unknown>>(handler: () => Promise<T> | T): Promise<CallToolResult> {
  try {
    return toolResult(await handler());
  } catch (error) {
    return toolError(error);
  }
}
