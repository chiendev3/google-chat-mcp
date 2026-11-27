// Config location and webhook registry.
// Everything lives in one per-user directory so the server works from any project:
//   <home>/webhooks.json      { "<name>": "https://chat.googleapis.com/v1/spaces/...?key=...&token=..." }
//   <home>/oauth-client.json  OAuth "Desktop app" client downloaded from Google Cloud Console
//   <home>/token.json         refresh token written by `google-chat-mcp-auth`
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const CONFIG_HOME = process.env.GCHAT_MCP_HOME ?? join(homedir(), ".google-chat-mcp");
export const WEBHOOKS_FILE = join(CONFIG_HOME, "webhooks.json");
export const OAUTH_CLIENT_FILE = join(CONFIG_HOME, "oauth-client.json");
export const TOKEN_FILE = join(CONFIG_HOME, "token.json");

const WEBHOOK_URL_PREFIX = "https://chat.googleapis.com/v1/spaces/";

/** Raised for local configuration problems; the message is safe to show the model. */
export class ConfigError extends Error {}

export function readJsonFile(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new ConfigError(`Cannot parse JSON file ${path}.`);
  }
}

/**
 * Loads webhook name → URL. Read on every call so edits apply without a restart.
 * Only Google Chat webhook URLs are accepted, so a typo cannot post text to another host.
 */
export function loadWebhooks(): Map<string, string> {
  const hooks = new Map<string, string>();
  if (!existsSync(WEBHOOKS_FILE)) return hooks;
  const raw = readJsonFile(WEBHOOKS_FILE);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ConfigError(`${WEBHOOKS_FILE} must be a JSON object of name → webhook URL.`);
  }
  for (const [name, url] of Object.entries(raw)) {
    if (typeof url !== "string" || !url.startsWith(WEBHOOK_URL_PREFIX)) {
      throw new ConfigError(`Webhook "${name}" in ${WEBHOOKS_FILE} is not a Google Chat webhook URL.`);
    }
    hooks.set(name, url);
  }
  return hooks;
}

export const WEBHOOK_NAME_PATTERN = /^[\p{L}\p{N}_.-]{1,100}$/u;

/** Validates and saves one webhook (adds or replaces by name). Returns true when it replaced one. */
export function saveWebhook(name: string, url: string): boolean {
  if (!WEBHOOK_NAME_PATTERN.test(name)) {
    throw new ConfigError("Webhook name may only contain letters, digits, '_', '.', '-' (max 100).");
  }
  if (!url.startsWith(WEBHOOK_URL_PREFIX) || !/[?&]key=/.test(url) || !/[?&]token=/.test(url)) {
    throw new ConfigError("Not a Google Chat webhook URL (https://chat.googleapis.com/v1/spaces/...?key=...&token=...).");
  }
  const hooks = loadWebhooks();
  const replaced = hooks.has(name);
  hooks.set(name, url);
  mkdirSync(CONFIG_HOME, { recursive: true });
  writeFileSync(WEBHOOKS_FILE, JSON.stringify(Object.fromEntries(hooks), null, 2), { encoding: "utf8", mode: 0o600 });
  return replaced;
}

/** Space resource name ("spaces/AAAA...") parsed from a webhook URL; never exposes key/token. */
export function spaceFromWebhookUrl(url: string): string {
  return new URL(url).pathname.replace(/^\/v1\//, "").replace(/\/messages$/, "");
}
