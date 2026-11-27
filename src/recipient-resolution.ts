// Turns recipient arguments (`to`, `webhook`, `space`, `user_email`) into one ResolvedTarget,
// then into a space resource name when an API call needs it.
import { ChatApiError, chatApiRequest } from "./chat-api-client.js";
import { ConfigError, loadWebhooks, spaceFromWebhookUrl } from "./config-paths-and-webhooks.js";
import { resolvePersonEmail, resolveTargetReference, type ResolvedTarget } from "./saved-spaces-and-people-store.js";

export interface RecipientArgs {
  to?: string;
  webhook?: string;
  space?: string;
  user_email?: string;
}

/**
 * Resolves the one recipient argument among `fields`. Exactly one must be set when `required`,
 * otherwise at most one (returns undefined when none is set).
 */
export function resolveRecipient(
  args: RecipientArgs,
  fields: (keyof RecipientArgs)[],
  options: { required: boolean }
): ResolvedTarget | undefined {
  const present = fields.filter((f) => args[f]);
  if (present.length > 1 || (options.required && present.length === 0)) {
    throw new ConfigError(`set ${options.required ? "exactly" : "at most"} one of ${fields.join(", ")}.`);
  }
  const field = present[0];
  const value = field && args[field]!;
  switch (field) {
    case undefined:
      return undefined;
    case "to":
      return resolveTargetReference(value!, { includeWebhooks: true });
    case "space":
      return resolveTargetReference(value!);
    case "user_email":
      return { kind: "person", email: resolvePersonEmail(value!) };
    case "webhook": {
      const url = loadWebhooks().get(value!);
      if (!url) throw new ConfigError(`No webhook named "${value}". Use gchat_list_saved to see valid names.`);
      return { kind: "webhook", name: value!, url };
    }
  }
}

/** Finds the existing 1:1 DM with a person; Chat API accepts an email in users/{id}. */
async function findDirectMessageSpace(email: string): Promise<string> {
  const query = new URLSearchParams({ name: `users/${email}` });
  try {
    return (await chatApiRequest<{ name: string }>(`spaces:findDirectMessage?${query}`)).name;
  } catch (error) {
    if (error instanceof ChatApiError && error.status === 404) {
      throw new ConfigError(
        `No 1:1 DM exists with ${email}. Ask the user to open a DM with that person in Google Chat once, then retry.`
      );
    }
    throw error;
  }
}

/** Space resource name for a target; a person maps to the existing DM (one API call). */
export async function spaceOf(target: ResolvedTarget): Promise<string> {
  switch (target.kind) {
    case "space":
      return target.space;
    case "webhook":
      return spaceFromWebhookUrl(target.url);
    case "person":
      return findDirectMessageSpace(target.email);
  }
}
