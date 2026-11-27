// Read-only tools that tell the model where it can send messages.
import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { chatApiRequest, toolError } from "../chat-api-client.js";
import { loadWebhooks, spaceFromWebhookUrl } from "../config-paths-and-webhooks.js";
import { hasUsableLogin } from "../oauth-token-store.js";
import { loadSavedPeople, loadSavedSpaces } from "../saved-spaces-and-people-store.js";

const ListSavedOutput = z.object({
  webhooks: z.array(z.object({ name: z.string(), space: z.string() })),
  spaces: z.array(z.object({ name: z.string(), space: z.string() })),
  people: z.array(z.object({ name: z.string(), email: z.string() })),
  oauth_logged_in: z.boolean()
});

const SpaceItem = z.object({ name: z.string(), display_name: z.string(), space_type: z.string() });
const ListSpacesOutput = z.object({ spaces: z.array(SpaceItem), next_page_token: z.string().optional() });

interface ApiSpace {
  name: string;
  displayName?: string;
  spaceType?: string;
}

export function registerListTargetsTools(server: McpServer): void {
  server.registerTool(
    "gchat_list_saved",
    {
      title: "List saved Google Chat targets",
      description:
        "List saved targets: webhooks (bot mode; name + space they post to), spaces (name + 'spaces/...') and people " +
        "(name + email), plus whether a Google OAuth login is saved (if not, gchat_login opens the login page). " +
        "Any saved name works as `to` in gchat_send_message. Save new ones with gchat_save (spaces, people) or " +
        "gchat_add_webhook (webhooks). Webhook URLs are never returned.",
      inputSchema: z.object({}).strict(),
      outputSchema: ListSavedOutput,
      annotations: { readOnlyHint: true, openWorldHint: false }
    },
    async () => {
      try {
        const webhooks = [...loadWebhooks()].map(([name, url]) => ({ name, space: spaceFromWebhookUrl(url) }));
        const spaces = [...loadSavedSpaces()].map(([name, space]) => ({ name, space }));
        const people = [...loadSavedPeople()].map(([name, email]) => ({ name, email }));
        const output = { webhooks, spaces, people, oauth_logged_in: hasUsableLogin() };
        return { content: [{ type: "text", text: JSON.stringify(output) }], structuredContent: output };
      } catch (error) {
        return toolError(error);
      }
    }
  );

  server.registerTool(
    "gchat_list_spaces",
    {
      title: "List Google Chat spaces",
      description:
        "List Google Chat spaces, group chats and DMs the OAuth user belongs to (requires OAuth). Returns " +
        "name ('spaces/...'), display_name (empty for DMs) and space_type, one page at a time. " +
        "Pass next_page_token back as page_token for more. Save a space for reuse with gchat_save.",
      inputSchema: z
        .object({
          space_type: z
            .enum(["SPACE", "GROUP_CHAT", "DIRECT_MESSAGE"])
            .optional()
            .describe("Only return this kind of space"),
          page_size: z.number().int().min(1).max(100).default(50),
          page_token: z.string().max(2000).optional().describe("next_page_token from a previous call")
        })
        .strict(),
      outputSchema: ListSpacesOutput,
      annotations: { readOnlyHint: true, openWorldHint: true }
    },
    async ({ space_type, page_size, page_token }) => {
      try {
        const query = new URLSearchParams({ pageSize: String(page_size) });
        if (page_token) query.set("pageToken", page_token);
        if (space_type) query.set("filter", `spaceType = "${space_type}"`);
        const data = await chatApiRequest<{ spaces?: ApiSpace[]; nextPageToken?: string }>(`spaces?${query}`);
        const output = {
          spaces: (data.spaces ?? []).map((s) => ({
            name: s.name,
            display_name: s.displayName ?? "",
            space_type: s.spaceType ?? "UNKNOWN"
          })),
          ...(data.nextPageToken ? { next_page_token: data.nextPageToken } : {})
        };
        return { content: [{ type: "text", text: JSON.stringify(output) }], structuredContent: output };
      } catch (error) {
        return toolError(error);
      }
    }
  );
}
