// gchat_add_webhook: opens the local browser form so the user pastes the webhook URL themselves.
// The URL is a secret, so it is never accepted as a tool argument or returned to the model.
import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { startAddWebhookForm } from "../add-webhook-browser-form.js";
import { waitUpTo } from "../loopback-browser-session.js";
import { runTool } from "../tool-results.js";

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
    ({ wait_seconds }) =>
      runTool(async (): Promise<z.infer<typeof AddWebhookOutput>> => {
        const form = await startAddWebhookForm();
        const name = await waitUpTo(form.done, wait_seconds * 1000);
        return name ? { status: "saved", name } : { status: "pending", form_url: form.formUrl };
      })
  );
}
