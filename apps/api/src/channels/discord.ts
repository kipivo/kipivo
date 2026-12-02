import { createPublicKey, verify } from "node:crypto";
import { z } from "zod";
import { channelsMissingInput, channelsRequestReceived } from "@kipivo/i18n/messages";
import {
  action,
  approvalAction,
  channelText,
  clip,
  InvalidSignature,
  json,
  readBody,
  timestampIsRecent,
  ChannelRequestError,
  type ApprovalButtons,
  type ChannelAdapter,
  type ChannelFetch,
  type ChannelUpdate,
} from "./adapter";

export type DiscordOptions = {
  token?: string;
  publicKey?: string;
  applicationId?: string;
  fetch?: ChannelFetch;
};
const snowflake = z.string().regex(/^\d{1,20}$/);
const actor = z.object({ id: snowflake, bot: z.literal(false).optional() });
const envelope = z.object({
  type: z.number().int(),
  id: snowflake.optional(),
  application_id: snowflake.optional(),
  guild_id: snowflake.optional(),
  channel_id: snowflake.optional(),
  channel: z.object({ id: snowflake }).optional(),
  member: z.object({ user: actor }).optional(),
  user: actor.optional(),
  message: z.object({ id: snowflake }).optional(),
  data: z
    .object({
      name: z.string().optional(),
      custom_id: z.string().max(100).optional(),
      options: z
        .array(z.object({ name: z.string(), type: z.literal(3), value: z.string() }))
        .optional(),
      component_type: z.number().int().optional(),
    })
    .optional(),
});
const record = z.object({ id: snowflake });

function ephemeral(content: string) {
  return Response.json({
    type: 4,
    data: { content: clip(content, 2000), flags: 64, allowed_mentions: { parse: [] } },
  });
}

function decode(raw: Buffer, applicationId: string): ChannelUpdate | Response | null {
  const parsed = envelope.safeParse(json(raw));
  if (!parsed.success) return null;
  const data = parsed.data;
  if (data.application_id && data.application_id !== applicationId) throw new InvalidSignature();
  if (data.type === 1) return Response.json({ type: 1 });
  if (data.application_id !== applicationId) throw new InvalidSignature();
  const channel = data.channel?.id ?? data.channel_id;
  const user = data.member?.user ?? data.user;
  if (!data.id || !channel || !user) return null;
  const identity = { updateId: data.id, actorId: user.id, chatId: channel };
  if (data.type === 3 && data.data?.component_type === 2 && data.message && data.data.custom_id) {
    return {
      ...identity,
      type: "callback",
      callbackId: data.id,
      messageId: data.message.id,
      action: action(data.data.custom_id),
    };
  }
  if (data.type !== 2) return null;
  const linking = data.data?.name === "kipivo_link";
  if (!linking && data.data?.name !== "kipivo_ask") return null;
  const option = data.data?.options?.find(({ name }) => name === (linking ? "code" : "question"));
  if (!option || !channelText(option.value))
    return ephemeral(channelsMissingInput({}, { locale: "en" }));
  const text = channelText(option.value);
  return {
    ...identity,
    type: "message",
    label: null,
    inlineAck: true,
    guestQuestion: !linking && !!data.guild_id,
    text: linking ? "" : text,
    linkCode: linking ? text : undefined,
  };
}

function content(text: string, buttons?: ApprovalButtons) {
  const choices =
    buttons && (buttons.canApprove ? (["approve", "reject"] as const) : (["reject"] as const));
  return {
    content: clip(text, 2000),
    flags: 4,
    allowed_mentions: { parse: [] },
    components: choices
      ? [
          {
            type: 1,
            components: choices.map((decision) => ({
              type: 2,
              style: decision === "approve" ? 3 : 4,
              label: decision === "approve" ? "Approve" : "Reject",
              custom_id: approvalAction(decision, buttons.approvalId),
            })),
          },
        ]
      : [],
  };
}

export function createDiscordAdapter({
  token,
  publicKey,
  applicationId,
  fetch: transport = fetch,
}: DiscordOptions): ChannelAdapter | undefined {
  if (
    !token ||
    !publicKey ||
    !/^[0-9a-f]{64}$/i.test(publicKey) ||
    !applicationId ||
    !snowflake.safeParse(applicationId).success
  )
    return;
  const key = createPublicKey({
    key: Buffer.from("302a300506032b6570032100" + publicKey, "hex"),
    format: "der",
    type: "spki",
  });
  async function call(method: "POST" | "PATCH", path: string, body: unknown) {
    const response = await transport("https://discord.com/api/v10/channels/" + path, {
      method,
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(1800),
      headers: { "Content-Type": "application/json", Authorization: "Bot " + token },
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new ChannelRequestError(
        response.status === 404 && method === "PATCH"
          ? 400
          : response.status === 404
            ? 403
            : response.status,
      );
    }
    return response.json();
  }
  const path = (chatId: string) => snowflake.parse(chatId) + "/messages";
  return {
    async read(request) {
      const timestamp = request.headers.get("X-Signature-Timestamp");
      const signature = request.headers.get("X-Signature-Ed25519");
      if (!timestampIsRecent(timestamp) || !signature || !/^[0-9a-f]{128}$/i.test(signature))
        throw new InvalidSignature();
      const raw = await readBody(request);
      if (
        !verify(
          null,
          Buffer.concat([Buffer.from(timestamp!), raw]),
          key,
          Buffer.from(signature, "hex"),
        )
      )
        throw new InvalidSignature();
      return decode(raw, applicationId);
    },
    async send(chatId, text, buttons) {
      return record.parse(await call("POST", path(chatId), content(text, buttons))).id;
    },
    async edit(chatId, messageId, text) {
      await call("PATCH", path(chatId) + "/" + snowflake.parse(messageId), content(text));
    },
    async answer(_callback, text) {
      return ephemeral(text);
    },
    acknowledge: (text) => ephemeral(text ?? channelsRequestReceived({}, { locale: "en" })),
  };
}
