// Config location, shared JSON file helpers, and the webhook registry.
// Everything lives in one per-user directory so the server works from any project:
//   <home>/webhooks.json      { "<name>": "https://chat.googleapis.com/v1/spaces/...?key=...&token=..." }
//   <home>/spaces.json, people.json   saved targets (saved-spaces-and-people-store.ts)
//   <home>/oauth-client.json  OAuth client JSON downloaded from Google Cloud Console
//   <home>/token.json         refresh token written by `gchat-login`
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// `||` so an empty GCHAT_MCP_HOME never writes secrets into the current directory.
export const CONFIG_HOME = process.env.GCHAT_MCP_HOME || join(homedir(), ".google-chat-mcp");
export const WEBHOOKS_FILE = join(CONFIG_HOME, "webhooks.json");
export const OAUTH_CLIENT_FILE = join(CONFIG_HOME, "oauth-client.json");
export const TOKEN_FILE = join(CONFIG_HOME, "token.json");

const WEBHOOK_URL_PREFIX = "https://chat.googleapis.com/v1/spaces/";
const NAME_PATTERN = /^[\p{L}\p{N}_.-]{1,100}$/u;

/** Raised for local configuration or input problems; the message is safe to show the model. */
export class ConfigError extends Error {}

export function readJsonFile(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new ConfigError(`Cannot parse JSON file ${path}.`);
  }
}

/**
 * Writes JSON readable only by the user (files hold secrets or personal contacts). Written to a
 * temp file and renamed, so a concurrent reader never sees half-written JSON.
 */
export function writePrivateJson(path: string, data: unknown): void {
  mkdirSync(CONFIG_HOME, { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(data, null, 2), { encoding: "utf8", mode: 0o600 });
  renameSync(temp, path);
}

/**
 * Loads a `{ name: string }` JSON file into a Map. Read on every call so edits apply without a
 * restart. An invalid entry (usually a hand edit) fails loudly instead of being dropped silently.
 */
export function loadStringMap(path: string, isValid: (value: string) => boolean, what: string): Map<string, string> {
  const map = new Map<string, string>();
  if (!existsSync(path)) return map;
  const raw = readJsonFile(path);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new ConfigError(`${path} must be a JSON object.`);
  for (const [name, value] of Object.entries(raw)) {
    if (typeof value !== "string" || !isValid(value)) throw new ConfigError(`Entry "${name}" in ${path} is not a valid ${what}.`);
    map.set(name, value);
  }
  return map;
}

export function assertValidName(name: string): void {
  if (!NAME_PATTERN.test(name)) {
    throw new ConfigError("Names may only contain letters, digits, '_', '.', '-' (max 100).");
  }
}

/** Only Google Chat webhook URLs are accepted, so a typo cannot post text to another host. */
export const loadWebhooks = () =>
  loadStringMap(WEBHOOKS_FILE, (url) => url.startsWith(WEBHOOK_URL_PREFIX), "Google Chat webhook URL");

/** Validates and saves one webhook (adds or replaces by name). Returns true when it replaced one. */
export function saveWebhook(name: string, url: string): boolean {
  assertValidName(name);
  if (!url.startsWith(WEBHOOK_URL_PREFIX) || !/[?&]key=/.test(url) || !/[?&]token=/.test(url)) {
    throw new ConfigError("Not a Google Chat webhook URL (https://chat.googleapis.com/v1/spaces/...?key=...&token=...).");
  }
  const hooks = loadWebhooks();
  const replaced = hooks.has(name);
  hooks.set(name, url);
  writePrivateJson(WEBHOOKS_FILE, Object.fromEntries(hooks));
  return replaced;
}

/** Space resource name ("spaces/AAAA...") parsed from a webhook URL; never exposes key/token. */
export function spaceFromWebhookUrl(url: string): string {
  return new URL(url).pathname.replace(/^\/v1\//, "").replace(/\/messages$/, "");
}
