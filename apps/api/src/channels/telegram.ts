import { createHash, timingSafeEqual } from "node:crypto";
import { id } from "@kipivo/protocol";
import { z } from "zod";

const webhookHeader = "X-Telegram-Bot-Api-Secret-Token";
const webhookLimit = 128 * 1024;
const telegramTextLimit = 4096;
const telegramId = z.number().int().positive().transform(String);
const chat = z.object({
  id: z
    .number()
    .int()
    .refine((value) => value !== 0)
    .transform(String),
  type: z.enum(["private", "group", "supergroup"]),
  title: z.string().optional(),
});
const telegramUser = z.object({ id: telegramId, is_bot: z.literal(false) });
const message = z.object({
  chat,
  from: telegramUser,
  text: z.string(),
  sender_chat: z.never().optional(),
});
const callback = z.object({
  id: z.string().min(1).max(128),
  from: telegramUser,
  message: z.object({ chat, message_id: telegramId }),
  data: z.string().max(64),
});
const envelope = z.object({ update_id: z.number().int().nonnegative().transform(String) });
const sentMessage = z.object({ message_id: telegramId });

export type TelegramAddress = { chatId: string; actorId: string };
type Update = TelegramAddress & { updateId: string };
export type ChannelMessage = Update & { type: "message"; label: string | null; text: string };
export type ChannelCallback = Update & {
  type: "callback";
  callbackId: string;
  messageId: string;
  action: { approvalId: string; decision: "approve" | "reject" } | null;
};
export type ChannelUpdate = ChannelMessage | ChannelCallback;
export type ApprovalButtons = { approvalId: string; canApprove: boolean };

export interface ChannelAdapter {
  authenticate(request: Request): boolean;
  readUpdate(request: Request): Promise<ChannelUpdate | null>;
  send(chatId: string, text: string, buttons?: ApprovalButtons): Promise<string>;
  edit(chatId: string, messageId: string, text: string): Promise<void>;
  answer(callbackId: string, text: string): Promise<void>;
}

export class InvalidUpdate extends Error {}

export class TelegramRequestError extends Error {
  constructor(
    readonly errorCode: number,
    readonly unchanged = false,
  ) {
    super("Telegram API request failed");
  }
}

export type TelegramOptions = {
  telegramBotToken?: string;
  telegramWebhookSecret?: string;
  fetch?: typeof globalThis.fetch;
};

export function digest(value: string) {
  return createHash("sha256").update(value).digest();
}

function decodeUpdate(value: unknown): ChannelUpdate | null {
  const parsed = envelope.safeParse(value);
  if (!parsed.success) throw new InvalidUpdate();
  const updateId = parsed.data.update_id;
  const update = value as { message?: unknown; callback_query?: unknown };
  const interaction = callback.safeParse(update.callback_query);
  if (interaction.success) {
    const data = interaction.data;
    const [prefix, decision, approvalId, extra] = data.data.split(":");
    return {
      type: "callback",
      updateId,
      chatId: data.message.chat.id,
      actorId: data.from.id,
      callbackId: data.id,
      messageId: data.message.message_id,
      action:
        prefix === "ka" &&
        (decision === "approve" || decision === "reject") &&
        approvalId !== undefined &&
        id.safeParse(approvalId).success &&
        extra === undefined
          ? { decision, approvalId }
          : null,
    };
  }
  const incoming = message.safeParse(update.message);
  if (!incoming.success) return null;
  const { chat: source, from, text } = incoming.data;
  return {
    type: "message",
    updateId,
    chatId: source.id,
    actorId: from.id,
    label: source.title?.replaceAll("\0", "").trim().slice(0, 255) || null,
    text: text.replaceAll("\0", "").trim(),
  };
}

async function readUpdate(request: Request) {
  if (!request.body) throw new InvalidUpdate();
  const reader = request.body.getReader();
  const parts: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > webhookLimit) {
        await reader.cancel();
        throw new InvalidUpdate();
      }
      parts.push(value);
    }
    return decodeUpdate(JSON.parse(Buffer.concat(parts, length).toString("utf8")));
  } catch (error) {
    if (error instanceof SyntaxError) throw new InvalidUpdate();
    throw error;
  } finally {
    reader.releaseLock();
  }
}

function replyMarkup(buttons?: ApprovalButtons) {
  if (!buttons) return { inline_keyboard: [] };
  const reject = { text: "Reject", callback_data: `ka:reject:${buttons.approvalId}` };
  const approve = { text: "Approve", callback_data: `ka:approve:${buttons.approvalId}` };
  return { inline_keyboard: [buttons.canApprove ? [approve, reject] : [reject]] };
}

function trimTelegramText(value: string) {
  if (value.length <= telegramTextLimit) return value;
  const clipped = value.slice(0, telegramTextLimit - 1).replace(/[\uD800-\uDBFF]$/u, "");
  return `${clipped}…`;
}

export function createTelegramAdapter({
  telegramBotToken: token,
  telegramWebhookSecret: secret,
  fetch: transport = globalThis.fetch,
}: TelegramOptions): ChannelAdapter | undefined {
  if (!token && !secret) return;
  if (
    !token ||
    !/^\d+:[A-Za-z0-9_-]+$/.test(token) ||
    !/^[A-Za-z0-9_-]{1,256}$/.test(secret ?? "")
  ) {
    throw new Error("Invalid Telegram bot token or webhook secret configuration");
  }
  const expectedSecret = digest(secret!);
  const endpoint = `https://api.telegram.org/bot${token}`;
  const apiResponse = z.object({
    ok: z.boolean(),
    result: z.unknown().optional(),
    error_code: z.number().optional(),
    description: z.string().optional(),
  });
  async function call(method: string, body: Record<string, unknown>) {
    const response = await transport(`${endpoint}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(2500),
    });
    const parsed = apiResponse.safeParse(await response.json().catch(() => null));
    if (!parsed.success || !response.ok || !parsed.data.ok) {
      const code = parsed.data?.error_code ?? response.status;
      const unchanged =
        method === "editMessageText" &&
        code === 400 &&
        /^Bad Request: message is not modified\b/i.test(parsed.data?.description ?? "");
      throw new TelegramRequestError(code, unchanged);
    }
    return parsed.data.result;
  }
  return {
    authenticate: (request) =>
      timingSafeEqual(digest(request.headers.get(webhookHeader) ?? ""), expectedSecret),
    readUpdate,
    async send(chatId, text, buttons) {
      const result = await call("sendMessage", {
        chat_id: chatId,
        text: trimTelegramText(text),
        link_preview_options: { is_disabled: true },
        ...(buttons && { reply_markup: replyMarkup(buttons) }),
      });
      return sentMessage.parse(result).message_id;
    },
    async edit(chatId, messageId, text) {
      await call("editMessageText", {
        chat_id: chatId,
        message_id: Number(messageId),
        text: trimTelegramText(text),
        link_preview_options: { is_disabled: true },
        reply_markup: replyMarkup(),
      });
    },
    async answer(callbackId, text) {
      await call("answerCallbackQuery", { callback_query_id: callbackId, text });
    },
  };
}
