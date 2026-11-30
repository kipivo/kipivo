import { createDecipheriv, createHash } from "node:crypto";
import { z } from "zod";
import {
  action,
  approvalAction,
  channelText,
  clip,
  digest,
  eventId,
  InvalidSignature,
  json,
  matchesHex,
  platformId,
  readBody,
  sameSecret,
  timestampIsRecent,
  ChannelRequestError,
  type ApprovalButtons,
  type ChannelAdapter,
  type ChannelFetch,
} from "./adapter";

export type FeishuOptions = {
  appId?: string;
  appSecret?: string;
  encryptKey?: string;
  verificationToken?: string;
  botOpenId?: string;
  fetch?: ChannelFetch;
};
const api = "https://open.feishu.cn/open-apis/";
const encrypted = z.object({ encrypt: z.string().min(1) });
const handshake = z.object({
  type: z.literal("url_verification"),
  token: z.string(),
  challenge: z.string().min(1).max(1024),
});
const envelope = z.object({
  schema: z.literal("2.0"),
  header: z.object({
    event_type: z.string(),
    event_id: eventId,
    app_id: platformId,
    token: z.string().optional(),
  }),
  event: z.unknown(),
});
const incoming = z.object({
  sender: z.object({
    sender_type: z.literal("user"),
    sender_id: z.object({ open_id: platformId }),
  }),
  message: z.object({
    message_id: platformId,
    chat_id: platformId,
    chat_type: z.enum(["p2p", "group"]),
    message_type: z.literal("text"),
    content: z.string(),
    mentions: z
      .array(z.object({ key: z.string().min(1), id: z.object({ open_id: platformId }) }))
      .optional(),
  }),
});
const callback = z.object({
  operator: z.object({ open_id: platformId }),
  context: z.object({ open_message_id: platformId, open_chat_id: platformId }),
  action: z.object({ tag: z.literal("button"), value: z.object({ kipivo: z.string().max(64) }) }),
});
const sent = z.object({ data: z.object({ message_id: platformId }) });
const tokenResult = z.object({
  tenant_access_token: z.string().min(1),
  expire: z.number().positive(),
});

function decrypt(input: unknown, key: Buffer) {
  const parsed = encrypted.safeParse(input);
  if (!parsed.success) return input;
  try {
    const bytes = Buffer.from(parsed.data.encrypt, "base64");
    const cipher = createDecipheriv("aes-256-cbc", key, bytes.subarray(0, 16));
    return json(Buffer.concat([cipher.update(bytes.subarray(16)), cipher.final()]));
  } catch {
    throw new InvalidSignature();
  }
}

function card(text: string, buttons?: ApprovalButtons) {
  const choices =
    buttons && (buttons.canApprove ? (["approve", "reject"] as const) : (["reject"] as const));
  const elements: unknown[] = [
    { tag: "div", text: { tag: "plain_text", content: clip(text, 4000) } },
  ];
  if (choices) {
    elements.push({
      tag: "action",
      actions: choices.map((decision) => ({
        tag: "button",
        type: decision === "approve" ? "primary" : "danger",
        text: { tag: "plain_text", content: decision === "approve" ? "Approve" : "Reject" },
        value: { kipivo: approvalAction(decision, buttons.approvalId) },
      })),
    });
  }
  return { config: { update_multi: true }, elements };
}

export function createFeishuAdapter({
  appId,
  appSecret,
  encryptKey,
  verificationToken,
  botOpenId,
  fetch: transport = fetch,
}: FeishuOptions): ChannelAdapter | undefined {
  if (!appId || !appSecret || !encryptKey || !verificationToken) return;
  const key = digest(encryptKey);
  let token: { value: string; expiresAt: number } | undefined;
  let inFlight: Promise<string> | undefined;
  async function call(method: "POST" | "PATCH", path: string, body: unknown, bearer?: string) {
    const response = await transport(api + path, {
      method,
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(1800),
      headers: {
        "Content-Type": "application/json",
        ...(bearer ? { Authorization: "Bearer " + bearer } : {}),
      },
    });
    const value = await response.json().catch(() => null);
    const parsed = z.object({ code: z.number() }).safeParse(value);
    if (!response.ok || !parsed.success || parsed.data.code !== 0) {
      const code = parsed.data?.code;
      if (bearer && (response.status === 401 || code === 99991663 || code === 99991664))
        token = undefined;
      throw new ChannelRequestError(
        method === "PATCH" && (response.status === 404 || code === 230011)
          ? 400
          : code === 230002 || code === 230013 || code === 230018
            ? 403
            : response.status,
      );
    }
    return value;
  }
  async function getToken() {
    if (token && token.expiresAt > Date.now()) return token.value;
    inFlight ??= (async () => {
      const result = tokenResult.parse(
        await call("POST", "auth/v3/tenant_access_token/internal", {
          app_id: appId,
          app_secret: appSecret,
        }),
      );
      token = {
        value: result.tenant_access_token,
        expiresAt: Date.now() + Math.max(0, result.expire - 60) * 1000,
      };
      return token.value;
    })().finally(() => {
      inFlight = undefined;
    });
    return inFlight;
  }
  return {
    async read(request) {
      const timestamp = request.headers.get("X-Lark-Request-Timestamp");
      const nonce = request.headers.get("X-Lark-Request-Nonce");
      const signature = request.headers.get("X-Lark-Signature");
      const raw = await readBody(request).catch((error) => {
        if (!signature) throw new InvalidSignature();
        throw error;
      });
      if (signature || timestamp || nonce) {
        if (!timestampIsRecent(timestamp) || !nonce || nonce.length > 128)
          throw new InvalidSignature();
        const expected = createHash("sha256")
          .update(timestamp! + nonce + encryptKey)
          .update(raw)
          .digest();
        if (!matchesHex(signature, expected)) throw new InvalidSignature();
      }
      let value;
      try {
        value = decrypt(json(raw), key);
      } catch (error) {
        if (!signature) throw new InvalidSignature();
        throw error;
      }
      const challenge = handshake.safeParse(value);
      if (challenge.success) {
        if (!sameSecret(challenge.data.token, verificationToken)) throw new InvalidSignature();
        return Response.json({ challenge: challenge.data.challenge });
      }
      if (!signature) throw new InvalidSignature();
      const parsed = envelope.safeParse(value);
      if (!parsed.success) return null;
      const { header, event } = parsed.data;
      if (
        header.app_id !== appId ||
        (header.token !== undefined && !sameSecret(header.token, verificationToken))
      )
        throw new InvalidSignature();
      if (header.event_type === "im.message.receive_v1") {
        const parsed = incoming.safeParse(event);
        if (!parsed.success) return null;
        const { message: msg, sender } = parsed.data;
        const content = z.object({ text: z.string() }).safeParse(json(msg.content));
        if (!content.success) return null;
        const mention = msg.mentions?.find(({ id }) => id.open_id === botOpenId)?.key;
        const text = channelText(
          mention ? content.data.text.replaceAll(mention, "") : content.data.text,
        );
        const question = /^\/kipivo_ask\s+([\s\S]+)$/.exec(text);
        return {
          type: "message",
          updateId: "message:" + msg.message_id,
          chatId: msg.chat_id,
          actorId: sender.sender_id.open_id,
          label: null,
          text: question?.[1]?.trim() ?? text,
          guestQuestion: msg.chat_type === "group" && !!(mention || question),
        };
      }
      if (header.event_type !== "card.action.trigger") return null;
      const parsedCallback = callback.safeParse(event);
      if (!parsedCallback.success) return null;
      const { operator, context, action: selected } = parsedCallback.data;
      return {
        type: "callback",
        updateId: "action:" + header.event_id,
        chatId: context.open_chat_id,
        actorId: operator.open_id,
        callbackId: header.event_id,
        messageId: context.open_message_id,
        action: action(selected.value.kipivo),
      };
    },
    async send(chatId, text, buttons) {
      const value = await call(
        "POST",
        "im/v1/messages?receive_id_type=chat_id",
        {
          receive_id: platformId.parse(chatId),
          msg_type: buttons ? "interactive" : "text",
          content: JSON.stringify(buttons ? card(text, buttons) : { text: clip(text, 4000) }),
        },
        await getToken(),
      );
      return sent.parse(value).data.message_id;
    },
    async edit(_chatId, messageId, text) {
      await call(
        "PATCH",
        "im/v1/messages/" + platformId.parse(messageId),
        {
          content: JSON.stringify(card(text)),
        },
        await getToken(),
      );
    },
    async answer(_callback, text) {
      return Response.json({ toast: { type: "info", content: clip(text, 200) } });
    },
  };
}
