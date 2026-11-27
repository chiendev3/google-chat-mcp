// Shared zod input schemas for tool arguments. Recipient values are resolved by
// recipient-resolution.ts, which searches saved names first (exact, then fuzzy).
import * as z from "zod/v4";

export const SpaceReferenceArg = z
  .string()
  .min(1)
  .max(500)
  .describe("Saved name (space or person, see gchat_list_saved), 'spaces/AAAAxyz', a space ID, or a Google Chat link");

export const PersonReferenceArg = z
  .string()
  .min(1)
  .max(200)
  .describe("Email, or a saved person name (see gchat_list_saved)");

export const RecipientArg = z
  .string()
  .min(1)
  .max(500)
  .describe(
    "Who to send to, as the user said it (e.g. 'An', 'team dev'). Saved webhooks, spaces and people are searched " +
      "first (exact name, then accent-insensitive full-name or word-start match; uncertain matches are returned to ask the user); otherwise an email, 'spaces/...' name, or Chat link"
  );

/** ISO-8601 timestamp with an explicit offset, e.g. '2026-11-27T00:00:00+07:00'. */
export const IsoTimestampArg = z.iso.datetime({ offset: true });

export const ThreadNameArg = z.string().regex(/^spaces\/[A-Za-z0-9_-]+\/threads\/[A-Za-z0-9_-]+$/);
