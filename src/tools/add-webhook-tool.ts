// gchat_add_webhook: opens the local browser form so the user pastes the webhook URL themselves.
// The URL is a secret, so it is never accepted as a tool argument or returned to the model.
import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { startAddWebhookForm } from "../add-webhook-browser-form.js";
import { toolError } from "../chat-api-client.js";

const AddWebhookOutput = z.object({
  status: z.enum(["saved", "pending"]),
  name: z.string().optional(),
  form_url: z.string().optional()
});

export function registerAddWebhookTool(server: McpServer): void {
  server.registerTool(
    "gchat_add_webhook",
    {
      title: "Add Google Chat webhook",
      description:
        "Open a form in the user's browser where they paste a name and Google Chat webhook URL; waits up to " +
        "wait_seconds and returns the saved name (status saved) or pending with form_url to show the user. " +
        "Never ask the user to paste the webhook URL into the chat; use this tool instead.",
      inputSchema: z
        .object({ wait_seconds: z.number().int().min(0).max(240).default(120).describe("How long to wait for the user") })
        .strict(),
      outputSchema: AddWebhookOutput,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
    },
    async ({ wait_seconds }) => {
      try {
        const form = await startAddWebhookForm();
        let timer: NodeJS.Timeout | undefined;
        const timeout = new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), wait_seconds * 1000); });
        const name = await Promise.race([form.done, timeout]).finally(() => clearTimeout(timer));
        const output = name ? { status: "saved" as const, name } : { status: "pending" as const, form_url: form.formUrl };
        return { content: [{ type: "text", text: JSON.stringify(output) }], structuredContent: output };
      } catch (error) {
        return toolError(error);
      }
    }
  );
}
