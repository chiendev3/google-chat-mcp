// gchat_send_message: one tool, three routes — named webhook, space (OAuth), or a person's DM (OAuth).
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { chatApiRequest, postToWebhook, resolveSpaceName, toolError, type ChatMessage } from "../chat-api-client.js";
import { ConfigError, loadWebhooks } from "../config-paths-and-webhooks.js";

// Google Chat caps message text at 4,096 characters.
const MAX_TEXT_LENGTH = 4096;

const SendMessageInput = z
  .object({
    text: z
      .string()
      .min(1)
      .max(MAX_TEXT_LENGTH)
      .describe("Message text, written in the syntax chosen by `format`"),
    format: z
      .enum(["chat", "markdown"])
      .default("chat")
      .describe(
        "chat: Google Chat syntax (*bold*, _italic_, ~strike~, `code`, <https://url|label>, <users/all>). " +
          "markdown: standard Markdown (**bold**, # headings, [label](url), tables, lists)"
      ),
    webhook: z.string().min(1).max(100).optional().describe("Configured webhook name from gchat_list_webhooks"),
    space: z
      .string()
      .regex(/^(spaces\/)?[A-Za-z0-9_-]+$/)
      .optional()
      .describe("Space resource name, e.g. 'spaces/AAAAxyz' (OAuth)"),
    user_email: z.email().optional().describe("Send to the existing 1:1 DM with this person (OAuth)"),
    thread_key: z
      .string()
      .min(1)
      .max(200)
      .optional()
      .describe("Custom thread key: replies into the thread with this key, or starts it"),
    thread_name: z
      .string()
      .regex(/^spaces\/[A-Za-z0-9_-]+\/threads\/[A-Za-z0-9_-]+$/)
      .optional()
      .describe("Reply to an existing thread, e.g. thread_name returned by a previous send")
  })
  .strict();

const SendMessageOutput = z.object({
  message_name: z.string(),
  space: z.string(),
  thread_name: z.string().optional(),
  create_time: z.string().optional(),
  via: z.enum(["webhook", "oauth"])
});

type SendArgs = z.infer<typeof SendMessageInput>;

function buildBody({ text, format, thread_key, thread_name }: SendArgs) {
  const thread = thread_name ? { name: thread_name } : thread_key ? { threadKey: thread_key } : undefined;
  // Only set markupSyntax for Markdown, so plain sends keep the space/app default.
  const markup = format === "markdown" ? { markupSyntax: "MARKUP_SYNTAX_MARKDOWN" } : {};
  return { body: { text, ...markup, ...(thread ? { thread } : {}) }, threaded: Boolean(thread) };
}

async function sendMessage(args: SendArgs): Promise<z.infer<typeof SendMessageOutput>> {
  const { body, threaded } = buildBody(args);
  const replyOption: Record<string, string> = threaded ? { messageReplyOption: "REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD" } : {};

  if (args.webhook) {
    const url = loadWebhooks().get(args.webhook);
    if (!url) throw new ConfigError(`No webhook named "${args.webhook}". Use gchat_list_webhooks to see valid names.`);
    const msg = await postToWebhook(url, body, replyOption);
    return toOutput(msg, "webhook");
  }

  const space = await resolveSpaceName(args);
  const query = new URLSearchParams(replyOption);
  const path = `${space}/messages${query.size ? `?${query}` : ""}`;
  const msg = await chatApiRequest<ChatMessage>(path, { method: "POST", body: JSON.stringify(body) });
  return toOutput({ ...msg, space: msg.space ?? { name: space } }, "oauth");
}

function toOutput(msg: ChatMessage, via: "webhook" | "oauth") {
  return {
    message_name: msg.name,
    space: msg.space?.name ?? msg.name.split("/messages/")[0],
    ...(msg.thread?.name ? { thread_name: msg.thread.name } : {}),
    ...(msg.createTime ? { create_time: msg.createTime } : {}),
    via
  };
}

export function registerSendMessageTool(server: McpServer): void {
  server.registerTool(
    "gchat_send_message",
    {
      title: "Send Google Chat message",
      description:
        "Send a text message to Google Chat and return the created message, space and thread names. " +
        "Set exactly one target: `webhook` (a name from gchat_list_webhooks, posts as the webhook bot), " +
        "`space` ('spaces/...' from gchat_list_spaces, posts as the OAuth user), or `user_email` (posts as the " +
        "OAuth user into the existing DM with that person; fails if no DM exists yet). Optional thread_key or " +
        "thread_name replies in a thread. Use format='markdown' for tables, headings or Markdown links. Sending cannot be undone, so only send text the user asked for.",
      inputSchema: SendMessageInput,
      outputSchema: SendMessageOutput,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true }
    },
    async (args): Promise<CallToolResult> => {
      const targets = [args.webhook, args.space, args.user_email].filter(Boolean).length;
      if (targets !== 1) {
        const text = "Error: set exactly one of webhook, space, or user_email.";
        return { content: [{ type: "text", text }], isError: true };
      }
      if (args.thread_key && args.thread_name) {
        return { content: [{ type: "text", text: "Error: set thread_key or thread_name, not both." }], isError: true };
      }
      try {
        const output = await sendMessage(args);
        return { content: [{ type: "text", text: JSON.stringify(output) }], structuredContent: output };
      } catch (error) {
        return toolError(error);
      }
    }
  );
}
