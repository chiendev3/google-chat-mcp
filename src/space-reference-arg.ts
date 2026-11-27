// Shared input schemas for recipient-like arguments. Values are resolved by
// resolveTargetReference, which searches saved names first (exact, then fuzzy).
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
      "first (exact name, then partial/accent-insensitive); otherwise an email, 'spaces/...' name, or Chat link"
  );
