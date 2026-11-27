// Shared shape for messages returned by read tools (list, search): bounded text and sender profile.
import * as z from "zod/v4";

/** Subset of the Chat API Message resource the read tools use. */
export interface ApiMessage {
  name: string;
  createTime?: string;
  text?: string;
  sender?: { name?: string; displayName?: string; email?: string; type?: string };
  thread?: { name?: string };
  space?: { name?: string };
  attachment?: unknown[];
}

export const MessageItem = z.object({
  name: z.string(),
  space: z.string(),
  create_time: z.string(),
  sender: z.object({
    name: z.string(),
    display_name: z.string().optional(),
    email: z.string().optional(),
    type: z.string()
  }),
  text: z.string(),
  text_truncated: z.boolean().optional(),
  thread_name: z.string().optional(),
  attachment_count: z.number().int().optional()
});

type MessageItemType = z.infer<typeof MessageItem>;

/** Space of a message: the `space` field when present, else derived from "spaces/X/messages/Y". */
export const spaceOfMessage = (m: Pick<ApiMessage, "name" | "space">) => m.space?.name ?? m.name.split("/messages/")[0];

/**
 * Maps an API message to the tool shape. Under user auth Google fills displayName/email only when
 * the sender shares a space or has prior affinity with the caller, so both stay optional.
 */
export function toMessageItem(m: ApiMessage, maxTextLength: number): MessageItemType {
  const text = m.text ?? "";
  const truncated = text.length > maxTextLength;
  const sender = m.sender ?? {};
  return {
    name: m.name,
    space: spaceOfMessage(m),
    create_time: m.createTime ?? "",
    sender: {
      name: sender.name ?? "unknown",
      ...(sender.displayName ? { display_name: sender.displayName } : {}),
      ...(sender.email ? { email: sender.email } : {}),
      type: sender.type ?? "UNKNOWN"
    },
    text: truncated ? text.slice(0, maxTextLength) : text,
    ...(truncated ? { text_truncated: true } : {}),
    ...(m.thread?.name ? { thread_name: m.thread.name } : {}),
    ...(m.attachment?.length ? { attachment_count: m.attachment.length } : {})
  };
}
