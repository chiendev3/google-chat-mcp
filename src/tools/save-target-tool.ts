// gchat_save: save a space (link / 'spaces/...' / verified bare ID) or a person (email) under a short
// name for later sends/reads. Webhooks are saved through gchat_add_webhook, because their URLs are secrets.
import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { ChatApiError, chatApiRequest } from "../chat-api-client.js";
import { ConfigError, isWebhookUrl } from "../config-paths-and-webhooks.js";
import { hasUsableLogin } from "../oauth-token-store.js";
import {
  BARE_SPACE_ID,
  isEmail,
  loadSavedPeople,
  loadSavedSpaces,
  parseSpaceReference,
  saveTarget,
  slugifyName
} from "../saved-spaces-and-people-store.js";
import { runTool } from "../tool-results.js";

const SaveInput = z
  .object({
    target: z.string().min(1).max(1000).describe("Space link, 'spaces/...' name, space ID, or a person's email"),
    name: z.string().min(1).max(100).optional().describe("Short name, e.g. 'team-dev' or 'an'")
  })
  .strict();

const SaveOutput = z.object({
  kind: z.enum(["space", "person"]),
  name: z.string(),
  value: z.string(),
  replaced: z.string().optional()
});

/** Space display name via OAuth, or undefined when not logged in or the lookup fails (the user can give a name). */
async function spaceDisplayName(space: string): Promise<string | undefined> {
  if (!hasUsableLogin()) return undefined;
  try {
    return (await chatApiRequest<{ displayName?: string }>(space)).displayName;
  } catch (error) {
    if (error instanceof ChatApiError) return undefined;
    throw error;
  }
}

/** A bare ID is accepted only when the logged-in user can see that space, so names never become fake spaces. */
async function verifyBareId(id: string): Promise<string> {
  const space = `spaces/${id}`;
  if (hasUsableLogin()) {
    try {
      await chatApiRequest(space);
      return space;
    } catch (error) {
      if (!(error instanceof ChatApiError)) throw error;
    }
  }
  throw new ConfigError(`"${id}" is not a saved name or a space I can verify. Pass the Chat link or 'spaces/${id}'.`);
}

async function save({ target, name }: z.infer<typeof SaveInput>): Promise<z.infer<typeof SaveOutput>> {
  if (isWebhookUrl(target)) {
    throw new ConfigError("That is a webhook URL (a secret). Use gchat_add_webhook so the user pastes it in the browser form.");
  }
  const value = target.trim();
  const email = isEmail(value) ? value.toLowerCase() : undefined;
  let space = email ? undefined : parseSpaceReference(value);
  if (!email && !space) {
    if (!BARE_SPACE_ID.test(value)) throw new ConfigError("Not a Google Chat space link, 'spaces/...' name, space ID, or email.");
    space = await verifyBareId(value);
  }

  // Only look up a default name when none was given (a space lookup is an API call).
  const defaultName = async () =>
    email ? slugifyName(email.split("@")[0]) : slugifyName((await spaceDisplayName(space!)) ?? "");
  const savedName = name ?? ((await defaultName()) || undefined);
  if (!savedName) throw new ConfigError(`Give a name for ${email ?? space} (no usable default name).`);

  // A generated name must not silently replace a different saved entry (e.g. two spaces called "General").
  if (!name) {
    const existing = (email ? loadSavedPeople() : loadSavedSpaces()).get(savedName);
    if (existing && existing !== (email ?? space)) {
      throw new ConfigError(`"${savedName}" is already saved for ${existing}. Give a different name with \`name\`.`);
    }
  }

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
        "(chat.google.com/room/..., mail.google.com/chat/...#chat/space/...), 'spaces/...', a space ID (checked " +
        "against Google first), or a person's email. `name` is optional: a person defaults to the email's local " +
        "part, a space to its display name (when logged in). Passing an existing `name` replaces that entry; a " +
        "generated name never replaces a different entry. Names are unique across webhooks, spaces and people. " +
        "Saved names then work as `to`, `space`, `user_email` or `sender` in other tools. Webhook URLs are " +
        "secrets: never accept them here; use gchat_add_webhook instead.",
      inputSchema: SaveInput,
      outputSchema: SaveOutput,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false }
    },
    (args) => runTool(() => save(args))
  );
}
