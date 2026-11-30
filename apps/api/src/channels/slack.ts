import { createHmac } from "node:crypto";
import { z } from "zod";
import {
  action,
  approvalAction,
  channelText,
  clip,
  eventId,
  InvalidSignature,
  json,
  matchesHex,
  platformId,
  readBody,
  timestampIsRecent,
  ChannelRequestError,
  type ApprovalButtons,
  type ChannelAdapter,
  type ChannelFetch,
  type ChannelUpdate,
} from "./adapter";

export type SlackOptions = {
  token?: string;
  signingSecret?: string;
  botUserId?: string;
  fetch?: ChannelFetch;
};
const slackId = z.string().regex(/^[A-Z0-9]{1,30}$/);
const messageId = z.string().regex(/^\d{1,20}\.\d{1,10}$/);
const event = z.object({
  type: z.literal("event_callback"),
  team_id: slackId,
  event_id: eventId,
  event: z.object({
    type: z.enum(["message", "app_mention"]),
    channel: slackId,
    user: slackId,
    text: z.string(),
    ts: messageId,
    channel_type: z.string().optional(),
    subtype: z.never().optional(),
    bot_id: z.never().optional(),
  }),
});
const interaction = z.object({
  type: z.literal("block_actions"),
  team: z.object({ id: slackId }),
  channel: z.object({ id: slackId }),
  user: z.object({ id: slackId }),
  container: z.object({ message_ts: messageId }),
  actions: z.tuple([z.object({ value: z.string().max(64), action_ts: messageId })]),
});
const challenge = z.object({
  type: z.literal("url_verification"),
  challenge: z.string().min(1).max(1024),
});
const command = z.object({
  command: z.enum(["/kipivo_link", "/kipivo_ask"]),
  team_id: slackId,
  channel_id: slackId,
  channel_name: z.string().max(200).optional(),
  user_id: slackId,
  text: z.string(),
  trigger_id: eventId,
});
const sentMessage = z.object({ ok: z.literal(true), ts: messageId });

function decodeForm(raw: Buffer): ChannelUpdate | null {
  const form = new URLSearchParams(raw.toString("utf8"));
  const payload = form.get("payload");
  if (payload) {
    const parsed = interaction.safeParse(json(payload));
    if (!parsed.success) return null;
    const {
      channel,
      user,
      team,
      container,
      actions: [clicked],
    } = parsed.data;
    return {
      type: "callback",
      updateId: "action:" + team.id + ":" + user.id + ":" + clicked.action_ts,
      chatId: team.id + ":" + channel.id,
      actorId: user.id,
      messageId: container.message_ts,
      callbackId: clicked.action_ts,
      action: action(clicked.value),
    };
  }
  const parsed = command.safeParse(Object.fromEntries(form));
  if (!parsed.success) return null;
  const data = parsed.data;
  const linking = data.command === "/kipivo_link";
  return {
    type: "message",
    updateId: "command:" + data.team_id + ":" + data.trigger_id,
    chatId: data.team_id + ":" + data.channel_id,
    actorId: data.user_id,
    label: data.channel_name ? channelText(data.channel_name) : null,
    inlineAck: true,
    text: linking ? "" : channelText(data.text),
    linkCode: linking ? channelText(data.text) : undefined,
    guestQuestion: !linking && /^[CG]/.test(data.channel_id),
  };
}

function decodeEvent(raw: Buffer, mention: string) {
  const decoded = json(raw);
  const handshake = challenge.safeParse(decoded);
  if (handshake.success) return Response.json({ challenge: handshake.data.challenge });
  const parsed = event.safeParse(decoded);
  if (!parsed.success) return null;
  const { team_id, event: msg } = parsed.data;
  const mentioned = msg.text.includes(mention);
  // Slack may deliver the same mention through both message and app_mention subscriptions.
  return {
    type: "message",
    updateId: "message:" + team_id + ":" + msg.channel + ":" + msg.ts,
    chatId: team_id + ":" + msg.channel,
    actorId: msg.user,
    label: null,
    guestQuestion: mentioned && /^[CG]/.test(msg.channel),
    text: channelText(msg.text.replaceAll(mention, "")),
  } satisfies ChannelUpdate;
}

function blocks(text: string, buttons?: ApprovalButtons) {
  const section = { type: "section", text: { type: "plain_text", text: clip(text, 3000) } };
  if (!buttons) return [section];
  const elements = (
    buttons.canApprove ? (["approve", "reject"] as const) : (["reject"] as const)
  ).map((decision) => ({
    type: "button",
    action_id: "kipivo_" + decision,
    text: { type: "plain_text", text: decision === "approve" ? "Approve" : "Reject" },
    value: approvalAction(decision, buttons.approvalId),
  }));
  return [section, { type: "actions", elements }];
}

export function createSlackAdapter({
  token,
  signingSecret,
  botUserId,
  fetch: transport = fetch,
}: SlackOptions): ChannelAdapter | undefined {
  if (!token || !signingSecret || !slackId.safeParse(botUserId).success) return;
  const mention = "<@" + botUserId + ">";
  async function call(method: string, body: Record<string, unknown>) {
    const response = await transport("https://slack.com/api/" + method, {
      method: "POST",
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(1800),
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
    });
    const decoded = await response.json().catch(() => null);
    const value = z.object({ ok: z.boolean(), error: z.string().optional() }).safeParse(decoded);
    if (!response.ok || !value.success || !value.data.ok) {
      const code = value.data?.error;
      throw new ChannelRequestError(
        code === "message_not_found"
          ? 400
          : code === "channel_not_found" || code === "not_in_channel" || code === "is_archived"
            ? 403
            : response.status,
      );
    }
    return decoded;
  }
  const channel = (chatId: string) => slackId.parse(chatId.split(":").at(-1));
  const body = (chatId: string, text: string, buttons?: ApprovalButtons) => ({
    channel: channel(chatId),
    text: clip(text, 3000),
    blocks: blocks(text, buttons),
    mrkdwn: false,
    unfurl_links: false,
    unfurl_media: false,
  });
  return {
    async read(request) {
      const timestamp = request.headers.get("X-Slack-Request-Timestamp");
      const signature = request.headers.get("X-Slack-Signature");
      if (!timestampIsRecent(timestamp) || !signature?.startsWith("v0="))
        throw new InvalidSignature();
      const raw = await readBody(request);
      const expected = createHmac("sha256", signingSecret)
        .update("v0:" + timestamp + ":")
        .update(raw)
        .digest();
      if (!matchesHex(signature.slice(3), expected)) throw new InvalidSignature();
      return request.headers.get("Content-Type")?.startsWith("application/x-www-form-urlencoded")
        ? decodeForm(raw)
        : decodeEvent(raw, mention);
    },
    async send(chatId, text, buttons) {
      const value = await call("chat.postMessage", body(chatId, text, buttons));
      return sentMessage.parse(value).ts;
    },
    async edit(chatId, ts, text) {
      await call("chat.update", { ...body(chatId, text), ts });
    },
    async answer(callback, text) {
      await call("chat.postEphemeral", {
        ...body(callback.chatId, text),
        user: platformId.parse(callback.actorId),
      });
      return undefined;
    },
    acknowledge: (text) =>
      text
        ? Response.json({
            response_type: "ephemeral",
            replace_original: false,
            text,
            mrkdwn: false,
          })
        : new Response(null, { status: 200 }),
  };
}
