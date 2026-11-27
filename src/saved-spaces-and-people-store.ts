// Saved targets and recipient lookup (local data only, no API calls).
//   <home>/webhooks.json  { "<name>": "<webhook URL>" }   (config-paths-and-webhooks.ts)
//   <home>/spaces.json    { "<name>": "spaces/AAAA..." }
//   <home>/people.json    { "<name>": "someone@example.com" }
// A name is unique across all three files, so any recipient argument maps to exactly one target.
import { join } from "node:path";
import {
  CONFIG_HOME,
  ConfigError,
  WEBHOOKS_FILE,
  assertValidName,
  isWebhookUrl,
  loadStringMap,
  loadWebhooks,
  writePrivateJson
} from "./config-paths-and-webhooks.js";

const SPACES_FILE = join(CONFIG_HOME, "spaces.json");
const PEOPLE_FILE = join(CONFIG_HOME, "people.json");
const SPACE_ID = "[A-Za-z0-9_-]{5,}";
const SPACE_RESOURCE = new RegExp(`^spaces/(${SPACE_ID})$`);
const SPACE_LINK = new RegExp(`(?:/room|/space|/dm|/app/chat|/spaces)/(${SPACE_ID})(?:[/?#]|$)`);
/** A bare ID such as "AAAAxyz123". Only gchat_save accepts it, after checking it exists. */
export const BARE_SPACE_ID = new RegExp(`^${SPACE_ID}$`);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const loadSavedSpaces = () => loadStringMap(SPACES_FILE, (v) => SPACE_RESOURCE.test(v), "'spaces/...' name");
export const loadSavedPeople = () => loadStringMap(PEOPLE_FILE, (v) => EMAIL.test(v), "email");
export const isEmail = (value: string) => EMAIL.test(value.trim());

/**
 * Extracts "spaces/<id>" from a "spaces/<id>" name or a Chat link such as chat.google.com/room/<id>,
 * chat.google.com/dm/<id>, chat.google.com/u/0/app/chat/<id>, mail.google.com/chat/u/0/#chat/space/<id>
 * or #chat/dm/<id>. A bare word is never treated as an ID here, so a person's name ("NguyenVanAn")
 * cannot turn into a space. Returns undefined when nothing matches.
 */
export function parseSpaceReference(input: string): string | undefined {
  const value = input.trim();
  const id = SPACE_RESOURCE.exec(value)?.[1] ?? SPACE_LINK.exec(value)?.[1];
  return id ? `spaces/${id}` : undefined;
}

export type ResolvedTarget =
  | { kind: "space"; space: string }
  | { kind: "person"; email: string }
  | { kind: "webhook"; name: string; url: string };

/** Turns a display name or email into a saved-name candidate, e.g. "Team Dev (VN)" → "team-dev-vn". */
export function slugifyName(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/đ/g, "d")
    .replace(/[^\p{L}\p{N}.]+/gu, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 100);
}

const words = (value: string) => slugifyName(value).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
/** Fuzzy key: no accents, lowercase, only letters/digits ("Team Dev" and "team-dev" both → "teamdev"). */
const fuzzyKey = (value: string) => words(value).join("");

/** Every run of whole consecutive words, joined: "bot-alerts-vn" → bot, botalerts, botalertsvn, alerts, alertsvn, vn. */
function wholeWordRuns(value: string): Set<string> {
  const w = words(value);
  const runs = new Set<string>();
  for (let i = 0; i < w.length; i++) for (let j = i + 1; j <= w.length; j++) runs.add(w.slice(i, j).join(""));
  return runs;
}

interface SavedEntry {
  target: ResolvedTarget;
  name: string;
  /** Whole-word runs of the saved name: the only keys that may be auto-picked. */
  runs: Set<string>;
  /** Normalized name and email local part: used only to list candidates, never to auto-pick. */
  searchText: string[];
}

function savedEntries(includeWebhooks: boolean): SavedEntry[] {
  const entries: SavedEntry[] = [];
  const add = (name: string, target: ResolvedTarget, alias?: string) =>
    entries.push({ name, target, runs: wholeWordRuns(name), searchText: [fuzzyKey(name), ...(alias ? [fuzzyKey(alias)] : [])] });
  if (includeWebhooks) for (const [name, url] of loadWebhooks()) add(name, { kind: "webhook", name, url });
  for (const [name, space] of loadSavedSpaces()) add(name, { kind: "space", space });
  for (const [name, email] of loadSavedPeople()) add(name, { kind: "person", email }, email.split("@")[0]);
  return entries;
}

const describe = (entries: SavedEntry[]) => entries.map((e) => `${e.target.kind}:${e.name}`).join(", ");

function ambiguous(input: string, candidates: SavedEntry[]): ConfigError {
  return new ConfigError(
    `"${input}" is not an exact saved name; possible matches: ${describe(candidates)}. Nothing was sent. ` +
      "Ask the user which one, then pass its exact name."
  );
}

/**
 * Fuzzy lookup that only auto-picks when certain, because a wrong pick sends to the wrong person.
 * Auto-pick: the input equals whole words of exactly one saved name ("team dev" → "team-dev",
 * "alerts" → "bot-alerts"). A partial word ("an" vs "anh", "hoa" vs "hoang"), an email local part,
 * or several whole-word matches only produce a candidate list for the user to choose from.
 */
function fuzzyMatch(entries: SavedEntry[], input: string): SavedEntry | undefined {
  const key = fuzzyKey(input);
  if (key.length < 2) return undefined;
  const whole = entries.filter((e) => e.runs.has(key));
  const full = whole.filter((e) => fuzzyKey(e.name) === key);
  if (full.length === 1) return full[0];
  if (whole.length === 1) return whole[0];
  if (whole.length > 1) throw ambiguous(input, whole);
  const partial = entries.filter((e) => e.searchText.some((t) => t.includes(key)));
  if (partial.length) throw ambiguous(input, partial);
  return undefined;
}

/**
 * Resolves what the user called a recipient. Saved targets are searched first (exact saved name, then
 * a certain whole-word match); only when nothing saved matches is the input read as an email,
 * "spaces/..." name, or Chat link. Webhooks are candidates only with includeWebhooks (sending).
 */
export function resolveTargetReference(input: string, options: { includeWebhooks?: boolean } = {}): ResolvedTarget {
  const value = input.trim();
  if (isWebhookUrl(value)) {
    throw new ConfigError("That is a webhook URL (a secret). Use gchat_add_webhook to save it, then pass its name.");
  }
  const entries = savedEntries(options.includeWebhooks ?? false);
  const exact = entries.filter((e) => e.name === value);
  if (exact.length === 1) return exact[0].target;
  if (exact.length > 1) throw ambiguous(input, exact); // only possible with hand-edited files

  const looksLiteral = isEmail(value) || /^https?:/i.test(value) || value.startsWith("spaces/");
  const hit = looksLiteral ? undefined : fuzzyMatch(entries, value);
  if (hit) return hit.target;

  if (isEmail(value)) return { kind: "person", email: value };
  const parsed = parseSpaceReference(value);
  if (parsed) return { kind: "space", space: parsed };
  throw new ConfigError(
    `No saved target matches "${input}" and it is not an email, 'spaces/...' name, or Chat link. Nothing was sent. ` +
      "Use gchat_list_saved to see saved names, gchat_list_spaces to find a space, or gchat_save to save it."
  );
}

/** Resolves a person argument (email, saved person name, or certain match) to an email. */
export function resolvePersonEmail(input: string): string {
  const target = resolveTargetReference(input);
  if (target.kind !== "person") throw new ConfigError(`"${input}" is a space, not a person. Pass it as \`space\`.`);
  return target.email;
}

/** Throws when `name` is already used by a saved target of another kind. */
function assertNameFree(name: string, kind: ResolvedTarget["kind"]): void {
  const usedBy =
    kind !== "webhook" && loadWebhooks().has(name) ? "webhook" :
    kind !== "space" && loadSavedSpaces().has(name) ? "space" :
    kind !== "person" && loadSavedPeople().has(name) ? "person" :
    undefined;
  if (usedBy) throw new ConfigError(`"${name}" is already saved as a ${usedBy}. Pick another name.`);
}

/** Adds or replaces a saved space or person. Returns the value it replaced, if any. */
export function saveTarget(name: string, target: Exclude<ResolvedTarget, { kind: "webhook" }>): string | undefined {
  assertValidName(name);
  assertNameFree(name, target.kind);
  const isSpace = target.kind === "space";
  const own = isSpace ? loadSavedSpaces() : loadSavedPeople();
  const previous = own.get(name);
  own.set(name, isSpace ? target.space : target.email);
  writePrivateJson(isSpace ? SPACES_FILE : PEOPLE_FILE, Object.fromEntries(own));
  return previous;
}

/** Validates and saves one webhook (adds or replaces by name). Returns true when it replaced one. */
export function saveWebhook(name: string, url: string): boolean {
  assertValidName(name);
  if (!isWebhookUrl(url)) {
    const truncated = /[?&]key=/.test(url) && !/[?&]token=/.test(url);
    throw new ConfigError(
      truncated
        ? "The webhook URL lost its '&token=...' part (a shell cut it at '&'). Run gchat-add-webhook without arguments and paste it in the browser form."
        : "Not a Google Chat webhook URL (https://chat.googleapis.com/v1/spaces/<id>/messages?key=...&token=...)."
    );
  }
  assertNameFree(name, "webhook");
  const hooks = loadWebhooks();
  const replaced = hooks.has(name);
  hooks.set(name, url);
  writePrivateJson(WEBHOOKS_FILE, Object.fromEntries(hooks));
  return replaced;
}
