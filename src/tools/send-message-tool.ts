// gchat_send_message: one tool, two delivery routes — a saved webhook (bot) or user OAuth (me).
// The recipient is resolved once (saved targets first), then routed by `as`.
import { readFileSync, statSync } from "node:fs";
import { extname, isAbsolute } from "node:path";
import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { chatApiRequest, postToWebhook } from "../chat-api-client.js";
import { spaceOfMessage, type ApiMessage } from "../chat-message-mapper.js";
import { ConfigError, loadWebhooks, spaceFromWebhookUrl } from "../config-paths-and-webhooks.js";
import { PersonReferenceArg, RecipientArg, SpaceReferenceArg, ThreadNameArg } from "../recipient-arg-schemas.js";
import { resolveRecipient, spaceOf } from "../recipient-resolution.js";
import type { ResolvedTarget } from "../saved-spaces-and-people-store.js";
import { runTool } from "../tool-results.js";

// Google Chat caps message text at 4,096 characters.
const MAX_TEXT_LENGTH = 4096;
// Message files are plain text; anything else is refused so the tool cannot be pointed at arbitrary files.
const MESSAGE_FILE_EXTENSIONS = new Set([".md", ".markdown", ".txt"]);
const MAX_FILE_BYTES = 64 * 1024;

const SendMessageInput = z
  .object({
    text: z.string().min(1).max(MAX_TEXT_LENGTH).optional().describe("Message text, written in the syntax chosen by `format`. Set this or `file`"),
    file: z
      .string()
      .min(1)
      .max(1000)
      .optional()
      .describe(
        "Absolute path to a .md/.markdown/.txt file whose UTF-8 content is the message. Line breaks and blank lines " +
          "are sent exactly as written, so use this for any multi-line message. Set this or `text`"
      ),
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
    webhook: z
      .string()
      .min(1)
      .max(100)
      .optional()
      .describe("Exact saved webhook name from gchat_list_saved (posts as the bot; with as='me' posts as the user into the webhook's space)"),
    space: SpaceReferenceArg.optional(),
    user_email: PersonReferenceArg.optional().describe("Send to the existing 1:1 DM with this person (OAuth)"),
    thread_key: z.string().min(1).max(200).optional().describe("Custom thread key: replies into the thread with this key, or starts it"),
    thread_name: ThreadNameArg.optional().describe("Reply to an existing thread, e.g. thread_name returned by a previous send")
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

/** Reads a message file as-is (BOM stripped, CRLF → LF) so its line breaks reach Google Chat untouched. */
export function readMessageFile(path: string): string {
  if (!isAbsolute(path)) throw new ConfigError(`file must be an absolute path: ${path}`);
  if (!MESSAGE_FILE_EXTENSIONS.has(extname(path).toLowerCase())) {
    throw new ConfigError(`file must be a .md, .markdown or .txt file: ${path}`);
  }
  let size: number;
  try {
    size = statSync(path).size;
  } catch {
    throw new ConfigError(`Message file not found or unreadable: ${path}`);
  }
  if (size > MAX_FILE_BYTES) throw new ConfigError(`Message file is too large (${size} bytes): ${path}`);
  const raw = readFileSync(path, "utf8");
  const text = (raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw).replace(/\r\n?/g, "\n").replace(/\s+$/, "");
  if (!text.trim()) throw new ConfigError(`Message file is empty: ${path}`);
  if (text.length > MAX_TEXT_LENGTH) {
    throw new ConfigError(`Message file has ${text.length} characters; Google Chat allows ${MAX_TEXT_LENGTH}.`);
  }
  return text;
}

/** Exactly one of `text` / `file` carries the message. */
function messageText({ text, file }: SendArgs): string {
  if (text !== undefined && file !== undefined) throw new ConfigError("set text or file, not both.");
  if (file !== undefined) return readMessageFile(file);
  if (text === undefined) throw new ConfigError("set text or file (a .md file keeps line breaks exactly).");
  return text;
}

function buildBody({ format, thread_key, thread_name }: SendArgs, text: string) {
  const thread = thread_name ? { name: thread_name } : thread_key ? { threadKey: thread_key } : undefined;
  // Only set markupSyntax for Markdown, so plain sends keep the space/app default.
  const markup = format === "markdown" ? { markupSyntax: "MARKUP_SYNTAX_MARKDOWN" } : {};
  return { body: { text, ...markup, ...(thread ? { thread } : {}) }, threaded: Boolean(thread) };
}

/**
 * Webhook URL when the message goes out as the bot, else undefined (send via OAuth).
 * as="bot" finds the saved webhook for the target space; as="me" never uses a webhook.
 */
function botWebhookUrl(target: ResolvedTarget, as: SendArgs["as"]): string | undefined {
  if (as === "me") return undefined;
  if (target.kind === "webhook") return target.url;
  if (as !== "bot") return undefined;
  if (target.kind === "person") throw new ConfigError('Bot mode (webhooks) cannot send direct messages to a person. Use as="me".');
  const match = [...loadWebhooks().values()].find((url) => spaceFromWebhookUrl(url) === target.space);
  if (!match) {
    throw new ConfigError(`No saved webhook posts to ${target.space}. Ask the user to add one with gchat_add_webhook, or use as="me".`);
  }
  return match;
}

async function sendMessage(args: SendArgs): Promise<z.infer<typeof SendMessageOutput>> {
  if (args.thread_key && args.thread_name) throw new ConfigError("set thread_key or thread_name, not both.");
  const text = messageText(args);
  const target = resolveRecipient(args, ["to", "webhook", "space", "user_email"], { required: true })!;
  const { body, threaded } = buildBody(args, text);
  const replyOption: Record<string, string> = threaded ? { messageReplyOption: "REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD" } : {};

  const webhookUrl = botWebhookUrl(target, args.as);
  if (webhookUrl) {
    const space = spaceFromWebhookUrl(webhookUrl);
    return toOutput(await unlessTimedOut(postToWebhook(webhookUrl, body, replyOption), space), "webhook", space);
  }

  const space = await spaceOf(target);
  const query = new URLSearchParams(replyOption);
  const path = `${space}/messages${query.size ? `?${query}` : ""}`;
  return toOutput(await unlessTimedOut(chatApiRequest<ApiMessage>(path, { method: "POST", body: JSON.stringify(body) }), space), "oauth", space);
}

/** A timed-out POST may still have been delivered, so the model must check before sending again. */
async function unlessTimedOut<T>(request: Promise<T>, space: string): Promise<T> {
  try {
    return await request;
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") {
      throw new ConfigError(
        `Google Chat did not answer in time; the message may or may not have been sent to ${space}. ` +
          "Check with gchat_list_messages before sending it again."
      );
    }
    throw error;
  }
}

/** The message was sent once we get here; tolerate a sparse response instead of failing (a retry would duplicate it). */
function toOutput(msg: Partial<ApiMessage>, via: "webhook" | "oauth", space: string): z.infer<typeof SendMessageOutput> {
  return {
    message_name: msg.name ?? "",
    space: msg.name ? spaceOfMessage(msg as ApiMessage) : space,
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
        "saved webhooks, spaces and people are searched first; when the match is not certain the candidates are " +
        "returned so you can ask the user. Explicit alternatives: `webhook` (posts as the webhook bot), `space` " +
        "('spaces/...' or Chat link, posts as the OAuth user), `user_email` (existing DM; fails if none exists). " +
        "Use as='bot' when the user wants it sent as the bot/webhook, as='me' to send as themselves. Optional " +
        "thread_key or thread_name replies in a thread. For any message longer than one line, first write it to a " +
        ".md file with your file-writing tool and pass its absolute path as `file` instead of `text`, so line breaks " +
        "and blank lines are kept. Use format='markdown' for tables, headings or Markdown links. " +
        "Sending cannot be undone, so only send text the user asked for.",
      inputSchema: SendMessageInput,
      outputSchema: SendMessageOutput,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true }
    },
    (args) => runTool(() => sendMessage(args))
  );
}
