// Saved targets and recipient lookup (local data only, no API calls).
//   <home>/spaces.json  { "<name>": "spaces/AAAA..." }
//   <home>/people.json  { "<name>": "someone@example.com" }
// A name is unique across both files, so any recipient argument can take it.
import { join } from "node:path";
import {
  CONFIG_HOME,
  ConfigError,
  assertValidName,
  loadStringMap,
  loadWebhooks,
  writePrivateJson
} from "./config-paths-and-webhooks.js";

const SPACES_FILE = join(CONFIG_HOME, "spaces.json");
const PEOPLE_FILE = join(CONFIG_HOME, "people.json");
const SPACE_ID = "[A-Za-z0-9_-]{5,}";
const SPACE_RESOURCE = new RegExp(`^spaces/(${SPACE_ID})$`);
// A bare ID must look like a real one (Google IDs are ~11 chars with uppercase), so a plain
// name such as "Hoang" or "nguyen" is never mistaken for a space.
const BARE_SPACE_ID = /^(?=[^A-Z]*[A-Z])[A-Za-z0-9_-]{9,}$/;
const SPACE_LINK = new RegExp(`(?:/room|/space|/dm|/app/chat|/spaces)/(${SPACE_ID})(?:[/?#]|$)`);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const loadSavedSpaces = () => loadStringMap(SPACES_FILE, (v) => SPACE_RESOURCE.test(v), "'spaces/...' name");
export const loadSavedPeople = () => loadStringMap(PEOPLE_FILE, (v) => EMAIL.test(v), "email");
export const isEmail = (value: string) => EMAIL.test(value.trim());

/**
 * Extracts "spaces/<id>" from a link or ID. Handles links such as
 * chat.google.com/room/<id>, chat.google.com/dm/<id>, chat.google.com/u/0/app/chat/<id>,
 * mail.google.com/chat/u/0/#chat/space/<id> and #chat/dm/<id>. Returns undefined when nothing matches.
 */
export function parseSpaceReference(input: string): string | undefined {
  const value = input.trim();
  const id = SPACE_RESOURCE.exec(value)?.[1] ?? BARE_SPACE_ID.exec(value)?.[0] ?? SPACE_LINK.exec(value)?.[1];
  return id ? `spaces/${id}` : undefined;
}

export type ResolvedTarget =
  | { kind: "space"; space: string }
  | { kind: "person"; email: string }
  | { kind: "webhook"; name: string; url: string };

/**
 * `full`: the whole normalized name. `wordStarts`: the normalized text from each word start
 * ("bot-alerts" → "botalerts", "alerts"), plus the same for a person's email local part.
 */
interface SavedEntry { target: ResolvedTarget; name: string; full: string; wordStarts: string[] }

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
const wordStarts = (value: string) => words(value).map((_, i, all) => all.slice(i).join(""));

/** Saved targets with precomputed match keys. */
function savedEntries(includeWebhooks: boolean): SavedEntry[] {
  const entries: SavedEntry[] = [];
  const add = (name: string, target: ResolvedTarget, alias?: string) =>
    entries.push({ name, target, full: fuzzyKey(name), wordStarts: [...wordStarts(name), ...(alias ? wordStarts(alias) : [])] });
  if (includeWebhooks) for (const [name, url] of loadWebhooks()) add(name, { kind: "webhook", name, url });
  for (const [name, space] of loadSavedSpaces()) add(name, { kind: "space", space });
  for (const [name, email] of loadSavedPeople()) add(name, { kind: "person", email }, email.split("@")[0]);
  return entries;
}

const describe = (entries: SavedEntry[]) => entries.map((e) => `${e.target.kind}:${e.name}`).join(", ");

/**
 * Fuzzy lookup that only auto-picks a confident match, because a wrong pick sends to the wrong person:
 * a unique full-name match, else a unique match at a word start ("alerts" → "bot-alerts").
 * Several word-start matches, or matches only inside a word ("an" in "tuan"), are returned as an
 * error listing the candidates so the model asks the user.
 */
function fuzzyMatch(entries: SavedEntry[], input: string): SavedEntry | undefined {
  const key = fuzzyKey(input);
  if (key.length < 2) return undefined;
  const full = entries.filter((e) => e.full === key);
  if (full.length === 1) return full[0];
  const atWordStart = entries.filter((e) => e.wordStarts.some((w) => w.startsWith(key)));
  if (atWordStart.length === 1) return atWordStart[0];
  const candidates = atWordStart.length ? atWordStart : entries.filter((e) => e.wordStarts.some((w) => w.includes(key)));
  if (candidates.length) {
    throw new ConfigError(
      `"${input}" is not an exact saved name; possible matches: ${describe(candidates)}. Ask the user which one, then pass its exact name.`
    );
  }
  return undefined;
}

/**
 * Resolves what the user called a recipient. Saved targets are searched first:
 * exact saved name, then a unique fuzzy match on the saved name or a saved person's email local part.
 * Only when nothing saved matches is the input parsed as an email, "spaces/..." name, ID, or Chat link.
 * Webhooks are candidates only with includeWebhooks (sending); reads never go through a webhook.
 */
export function resolveTargetReference(input: string, options: { includeWebhooks?: boolean } = {}): ResolvedTarget {
  const value = input.trim();
  const entries = savedEntries(options.includeWebhooks ?? false);
  // An exact space/person name wins over a webhook with the same name (OAuth route is more specific).
  const exact = entries.filter((e) => e.name === value);
  if (exact.length) return (exact.find((e) => e.target.kind !== "webhook") ?? exact[0]).target;

  const looksLiteral = isEmail(value) || /^https?:/i.test(value) || value.startsWith("spaces/");
  const hit = looksLiteral ? undefined : fuzzyMatch(entries, value);
  if (hit) return hit.target;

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

/**
 * Adds or replaces a saved target. A name already used by the other kind is rejected so names stay
 * unambiguous. Returns the value it replaced, if any.
 */
export function saveTarget(name: string, target: Exclude<ResolvedTarget, { kind: "webhook" }>): string | undefined {
  assertValidName(name);
  const isSpace = target.kind === "space";
  const own = isSpace ? loadSavedSpaces() : loadSavedPeople();
  const other = isSpace ? loadSavedPeople() : loadSavedSpaces();
  if (other.has(name)) throw new ConfigError(`"${name}" is already saved as a ${isSpace ? "person" : "space"}. Pick another name.`);
  const previous = own.get(name);
  own.set(name, isSpace ? target.space : target.email);
  writePrivateJson(isSpace ? SPACES_FILE : PEOPLE_FILE, Object.fromEntries(own));
  return previous;
}
