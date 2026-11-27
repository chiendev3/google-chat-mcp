// gchat_send_message: one tool, three routes — named webhook, space (OAuth), or a person's DM (OAuth).
// `to` picks the route by searching saved targets first.
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { chatApiRequest, postToWebhook, resolveSpaceName, toolError, type ChatMessage } from "../chat-api-client.js";
import { ConfigError, loadWebhooks, spaceFromWebhookUrl } from "../config-paths-and-webhooks.js";
import { resolveTargetReference } from "../saved-spaces-and-people-store.js";
import { PersonReferenceArg, RecipientArg, SpaceReferenceArg } from "../space-reference-arg.js";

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
    to: RecipientArg.optional(),
    as: z
      .enum(["auto", "bot", "me"])
      .default("auto")
      .describe(
        "bot: post through a saved webhook (shows as the webhook bot; for a space, its saved webhook is found). " +
          "me: post as the OAuth user. auto: follow what the target resolves to"
      ),
    webhook: z.string().min(1).max(100).optional().describe("Exact configured webhook name from gchat_list_saved"),
    space: SpaceReferenceArg.optional(),
    user_email: PersonReferenceArg.optional().describe("Send to the existing 1:1 DM with this person (OAuth)"),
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

type SpaceArgs = { space?: string; user_email?: string };

/**
 * Chooses webhook (bot) or OAuth (me) delivery. `to` searches saved webhooks/spaces/people first.
 * as="bot" finds the saved webhook that posts to the resolved space; as="me" sends a webhook
 * target through OAuth into the webhook's space. Everything here is local; no API call.
 */
function pickRoute(args: SendArgs): { webhookUrl: string } | { spaceArgs: SpaceArgs } {
  const hooks = loadWebhooks();
  let webhookName = args.webhook;
  let spaceArgs: SpaceArgs = { space: args.space, user_email: args.user_email };
  if (args.to) {
    const target = resolveTargetReference(args.to, { includeWebhooks: true });
    if (target.kind === "webhook") webhookName = target.name;
    else spaceArgs = target.kind === "space" ? { space: target.space } : { user_email: target.email };
  }

  if (webhookName) {
    const url = hooks.get(webhookName);
    if (!url) throw new ConfigError(`No webhook named "${webhookName}". Use gchat_list_saved to see valid names.`);
    return args.as === "me" ? { spaceArgs: { space: spaceFromWebhookUrl(url) } } : { webhookUrl: url };
  }
  if (args.as !== "bot") return { spaceArgs };

  const target = spaceArgs.user_email ? undefined : resolveTargetReference(spaceArgs.space!);
  if (!target || target.kind !== "space") {
    throw new ConfigError('Bot mode (webhooks) cannot send direct messages to a person. Use as="me".');
  }
  const match = [...hooks].find(([, url]) => spaceFromWebhookUrl(url) === target.space);
  if (!match) {
    throw new ConfigError(
      `No saved webhook posts to ${target.space}. Ask the user to add one with gchat_add_webhook, or use as="me".`
    );
  }
  return { webhookUrl: match[1] };
}

async function sendMessage(args: SendArgs): Promise<z.infer<typeof SendMessageOutput>> {
  const { body, threaded } = buildBody(args);
  const replyOption: Record<string, string> = threaded ? { messageReplyOption: "REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD" } : {};

  const route = pickRoute(args);
  if ("webhookUrl" in route) {
    const msg = await postToWebhook(route.webhookUrl, body, replyOption);
    return toOutput(msg, "webhook");
  }

  const space = await resolveSpaceName(route.spaceArgs);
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
        "Set exactly one target. Prefer `to` with the recipient exactly as the user named it (a person or group): " +
        "saved webhooks, spaces and people are searched first, and an ambiguous match returns the candidates to ask " +
        "the user about. Explicit alternatives: `webhook` (posts as the webhook bot), `space` ('spaces/...' or Chat " +
        "link, posts as the OAuth user), `user_email` (existing DM; fails if none exists). Use as='bot' when the user " +
        "wants it sent as the bot/webhook, as='me' to send as themselves. Optional thread_key or " +
        "thread_name replies in a thread. Use format='markdown' for tables, headings or Markdown links. Sending cannot be undone, so only send text the user asked for.",
      inputSchema: SendMessageInput,
      outputSchema: SendMessageOutput,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true }
    },
    async (args): Promise<CallToolResult> => {
      const targets = [args.to, args.webhook, args.space, args.user_email].filter(Boolean).length;
      if (targets !== 1) {
        const text = "Error: set exactly one of to, webhook, space, or user_email.";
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
