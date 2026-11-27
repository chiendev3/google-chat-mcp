// gchat_save: save a space (link/ID) or a person (email) under a short name for later sends/reads.
// Webhooks are saved separately through gchat_add_webhook, because their URLs are secrets.
import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { chatApiRequest } from "../chat-api-client.js";
import { ConfigError } from "../config-paths-and-webhooks.js";
import { hasUsableLogin } from "../oauth-token-store.js";
import { isEmail, parseSpaceReference, saveTarget, slugifyName } from "../saved-spaces-and-people-store.js";
import { runTool } from "../tool-results.js";

const SaveInput = z
  .object({
    target: z.string().min(1).max(1000).describe("Space link/ID or a person's email"),
    name: z.string().min(1).max(100).optional().describe("Short name, e.g. 'team-dev' or 'an'")
  })
  .strict();

const SaveOutput = z.object({
  kind: z.enum(["space", "person"]),
  name: z.string(),
  value: z.string(),
  replaced: z.string().optional()
});

/** Default name for a space: its display name (needs OAuth); DMs have none. */
async function defaultSpaceName(space: string): Promise<string | undefined> {
  if (!hasUsableLogin()) return undefined;
  const info = await chatApiRequest<{ displayName?: string }>(space);
  return info.displayName ? slugifyName(info.displayName) : undefined;
}

async function save({ target, name }: z.infer<typeof SaveInput>): Promise<z.infer<typeof SaveOutput>> {
  if (/chat\.googleapis\.com\/v1\/spaces\/.*[?&](key|token)=/.test(target)) {
    throw new ConfigError("That is a webhook URL (a secret). Use gchat_add_webhook so the user pastes it in the browser form.");
  }
  const email = isEmail(target) ? target.trim().toLowerCase() : undefined;
  const space = email ? undefined : parseSpaceReference(target);
  if (!email && !space) throw new ConfigError("Not a Google Chat space link, 'spaces/...' name, space ID, or email.");

  // Empty slug (e.g. a name made only of symbols) means there is no usable default.
  const savedName = name ?? ((email ? slugifyName(email.split("@")[0]) : await defaultSpaceName(space!)) || undefined);
  if (!savedName) throw new ConfigError(`Give a name for ${email ?? space} (no usable default name).`);

  const replaced = saveTarget(savedName, email ? { kind: "person", email } : { kind: "space", space: space! });
  return { kind: email ? "person" : "space", name: savedName, value: email ?? space!, ...(replaced ? { replaced } : {}) };
}

export function registerSaveTargetTool(server: McpServer): void {
  server.registerTool(
    "gchat_save",
    {
      title: "Save Google Chat space or person",
      description:
        "Save a Google Chat space or a person under a short name. `target` is a space link pasted from the browser " +
        "(chat.google.com/room/..., mail.google.com/chat/...#chat/space/...), 'spaces/...', a space ID, or a person's " +
        "email. `name` is optional: a person defaults to the email's local part, a space to its display name " +
        "(when logged in). Saving an existing name replaces it. Saved names then work as `to`, `space`, " +
        "`user_email` or `sender` in other tools. Webhook URLs are secrets: never accept them here; use " +
        "gchat_add_webhook instead.",
      inputSchema: SaveInput,
      outputSchema: SaveOutput,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    (args) => runTool(() => save(args))
  );
}
