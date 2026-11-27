// Saved targets: short names for spaces and people.
//   <home>/spaces.json  { "<name>": "spaces/AAAA..." }
//   <home>/people.json  { "<name>": "someone@example.com" }
// A name is unique across both files, so any `space`, `user_email` or `sender` argument can take it.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CONFIG_HOME, ConfigError, loadWebhooks, readJsonFile } from "./config-paths-and-webhooks.js";

export const SPACES_FILE = join(CONFIG_HOME, "spaces.json");
export const PEOPLE_FILE = join(CONFIG_HOME, "people.json");
export const SAVED_NAME_PATTERN = /^[\p{L}\p{N}_.-]{1,100}$/u;
const SPACE_ID = "[A-Za-z0-9_-]{5,}";
const SPACE_RESOURCE = new RegExp(`^spaces/${SPACE_ID}$`);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function loadNameMap(file: string, isValid: (value: string) => boolean): Map<string, string> {
  const map = new Map<string, string>();
  if (!existsSync(file)) return map;
  const raw = readJsonFile(file);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new ConfigError(`${file} must be a JSON object.`);
  for (const [name, value] of Object.entries(raw)) {
    if (typeof value === "string" && isValid(value)) map.set(name, value);
  }
  return map;
}

function writeNameMap(file: string, map: Map<string, string>): void {
  mkdirSync(CONFIG_HOME, { recursive: true });
  writeFileSync(file, JSON.stringify(Object.fromEntries(map), null, 2), { encoding: "utf8", mode: 0o600 });
}

export const loadSavedSpaces = () => loadNameMap(SPACES_FILE, (v) => SPACE_RESOURCE.test(v));
export const loadSavedPeople = () => loadNameMap(PEOPLE_FILE, (v) => EMAIL.test(v));
export const isEmail = (value: string) => EMAIL.test(value.trim());

/**
 * Extracts "spaces/<id>" from a link or ID. Handles links such as
 * chat.google.com/room/<id>, chat.google.com/dm/<id>, chat.google.com/u/0/app/chat/<id>,
 * mail.google.com/chat/u/0/#chat/space/<id> and #chat/dm/<id>. Returns undefined when nothing matches.
 */
export function parseSpaceReference(input: string): string | undefined {
  const value = input.trim();
  const resource = new RegExp(`^(?:spaces/)?(${SPACE_ID})$`).exec(value);
  if (resource) return `spaces/${resource[1]}`;
  const link = new RegExp(`(?:/room|/space|/dm|/app/chat|/spaces)/(${SPACE_ID})(?:[/?#]|$)`).exec(value);
  return link ? `spaces/${link[1]}` : undefined;
}

export type ResolvedTarget =
  | { kind: "space"; space: string }
  | { kind: "person"; email: string }
  | { kind: "webhook"; name: string };

interface SavedEntry { kind: ResolvedTarget["kind"]; name: string; value: string }

function savedEntries(includeWebhooks: boolean): SavedEntry[] {
  const entries: SavedEntry[] = [];
  if (includeWebhooks) for (const [name, url] of loadWebhooks()) entries.push({ kind: "webhook", name, value: url });
  for (const [name, space] of loadSavedSpaces()) entries.push({ kind: "space", name, value: space });
  for (const [name, email] of loadSavedPeople()) entries.push({ kind: "person", name, value: email });
  return entries;
}

const toTarget = (e: SavedEntry): ResolvedTarget =>
  e.kind === "webhook" ? { kind: "webhook", name: e.name } :
  e.kind === "space" ? { kind: "space", space: e.value } :
  { kind: "person", email: e.value };

/** Fuzzy key: no accents, lowercase, only letters/digits ("Team Dev" and "team-dev" both → "teamdev"). */
const fuzzyKey = (value: string) => slugifyName(value).replace(/[^\p{L}\p{N}]/gu, "");

/**
 * Resolves what the user called a recipient. Saved targets are searched first:
 * exact saved name, then a unique fuzzy match on the saved name or a saved person's email local part.
 * Only when nothing saved matches is the input parsed as an email, "spaces/..." name, ID, or Chat link.
 */
export function resolveTargetReference(input: string, options: { includeWebhooks?: boolean } = {}): ResolvedTarget {
  const value = input.trim();
  const entries = savedEntries(options.includeWebhooks ?? false);
  // An exact space/person name wins over a webhook with the same name (OAuth route is more specific).
  const exact = entries.filter((e) => e.name === value);
  if (exact.length) return toTarget(exact.find((e) => e.kind !== "webhook") ?? exact[0]);

  const key = fuzzyKey(value);
  if (key.length >= 2 && !isEmail(value) && !/^https?:/i.test(value) && !value.startsWith("spaces/")) {
    const matches = entries.filter(
      (e) => fuzzyKey(e.name).includes(key) || (e.kind === "person" && fuzzyKey(e.value.split("@")[0]).includes(key))
    );
    const full = matches.filter((e) => fuzzyKey(e.name) === key);
    if (matches.length === 1 || full.length === 1) return toTarget(full.length === 1 ? full[0] : matches[0]);
    if (matches.length > 1) {
      const list = matches.map((m) => `${m.kind}:${m.name}`).join(", ");
      throw new ConfigError(`"${input}" matches several saved targets (${list}). Ask the user which one, then pass its exact name.`);
    }
  }

  if (isEmail(value)) return { kind: "person", email: value };
  const parsed = parseSpaceReference(value);
  if (parsed) return { kind: "space", space: parsed };
  throw new ConfigError(
    `No saved target matches "${input}" and it is not an email, 'spaces/...' name, or Chat link. ` +
      "Use gchat_list_saved to see saved names, gchat_list_spaces to find a space, or gchat_save to save it."
  );
}

/** Resolves a person argument (email, saved person name, or fuzzy match) to an email. */
export function resolvePersonEmail(input: string): string {
  const target = resolveTargetReference(input);
  if (target.kind !== "person") throw new ConfigError(`"${input}" is a space, not a person. Pass it as \`space\`.`);
  return target.email;
}

/** Turns a display name or email into a saved-name candidate, e.g. "Team Dev (VN)" → "team-dev-vn". */
export function slugifyName(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}.]+/gu, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 100);
}

/**
 * Adds or replaces a saved target. A name already used by the other kind is rejected so names stay
 * unambiguous. Returns the value it replaced, if any.
 */
export function saveTarget(name: string, target: Exclude<ResolvedTarget, { kind: "webhook" }>): string | undefined {
  if (!SAVED_NAME_PATTERN.test(name)) {
    throw new ConfigError("Saved name may only contain letters, digits, '_', '.', '-' (max 100).");
  }
  const spaces = loadSavedSpaces();
  const people = loadSavedPeople();
  const [own, other, file, value] =
    target.kind === "space" ? [spaces, people, SPACES_FILE, target.space] : [people, spaces, PEOPLE_FILE, target.email];
  if (other.has(name)) {
    throw new ConfigError(`"${name}" is already saved as a ${target.kind === "space" ? "person" : "space"}. Pick another name.`);
  }
  const previous = own.get(name);
  own.set(name, value);
  writeNameMap(file, own);
  return previous;
}
