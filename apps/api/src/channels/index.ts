import { ORPCError } from "@orpc/server";
import { channelProvider } from "@kipivo/protocol";
import { ownedBot, lockWorkspaceBot, addBotMessage } from "../bots/bots";
import { enqueueCloudTurn } from "../bots/cloud-turns";
import { translate } from "@kipivo/i18n/copy";
import { and, eq } from "drizzle-orm";
import { decideApproval } from "../bots/bot-approvals";
import { dispatchBotMessage, type BotServices } from "../bots/bots";
import type { Db, Tx } from "@kipivo/db/factory";
import { approvals } from "@kipivo/db/schema";
import {
  channelBinding,
  claimUpdate,
  createLinkChallenge,
  listBindings,
  redeemLink,
  removeBinding,
  type ChannelSource,
} from "./bindings";
import {
  approvalStatusLabel,
  flushChannelOutbox,
  ownsApprovalCard,
  queueChannelReply,
  truncatedReview,
} from "./outbox";
import {
  InvalidUpdate,
  InvalidSignature,
  clip,
  type ChannelAdapter,
  type ChannelAdapters,
  type ChannelCallback,
  type ChannelMessage,
  type ChannelProvider,
} from "./adapter";
import { createTelegramAdapter, type TelegramOptions } from "./telegram";

export { flushChannelOutbox, queueChannelApproval, queueChannelReply } from "./outbox";

const approvalUnavailable = (provider: ChannelProvider) =>
  provider === "telegram"
    ? "This approval is unavailable for your Telegram account or chat."
    : translate("en", "channels.approvalUnavailable");
type IncomingMessage = ChannelMessage & ChannelSource;
type IncomingCallback = ChannelCallback & ChannelSource;
const linkCommand = /^\/kipivo_link(?:\s+(\S+))?\s*$/;
type Binding = NonNullable<Awaited<ReturnType<typeof channelBinding>>>;

class DuplicateUpdate extends Error {}
class BindingUnavailable extends Error {}
class TruncatedReviewRequired extends Error {}

export function createChannelGateway(
  services: BotServices,
  options: ChannelAdapters | TelegramOptions,
) {
  const { db } = services;
  // Keep the Telegram-only constructor for existing callers.
  const adapters: ChannelAdapters =
    "telegram" in options
      ? options
      : {
          telegram: createTelegramAdapter(options),
          slack: undefined,
          discord: undefined,
          feishu: undefined,
        };
  const providers = channelProvider.options.filter((provider) => !!adapters[provider]);
  const deliveries = new Map<ChannelProvider, Promise<void>>();
  async function flush() {
    await Promise.all(
      providers.map((provider) => {
        const inFlight = deliveries.get(provider);
        if (inFlight) return inFlight;
        const delivery = flushChannelOutbox(db, provider, adapters[provider]!).finally(() => {
          deliveries.delete(provider);
        });
        deliveries.set(provider, delivery);
        return delivery;
      }),
    );
  }
  return {
    list: (userId: string, { botId }: { botId: string }) => listBindings(db, userId, botId),
    async providers(userId: string, { botId }: { botId: string }) {
      await ownedBot(db, userId, botId);
      return providers;
    },
    bind(
      userId: string,
      { botId, provider = "telegram" }: { botId: string; provider?: ChannelProvider },
    ) {
      if (!adapters[provider]) throw new ORPCError("SERVICE_UNAVAILABLE");
      return createLinkChallenge(db, userId, botId, provider);
    },
    unbind: (userId: string, { bindingId }: { bindingId: string }) =>
      removeBinding(db, userId, bindingId),
    async webhook(request: Request, name = "telegram") {
      const provider = channelProvider.safeParse(name).data;
      if (!provider) return new Response(null, { status: 404 });
      const adapter = adapters[provider];
      if (!adapter) return new Response(null, { status: 404 });
      try {
        const update = await adapter.read(request);
        if (update instanceof Response) return update;
        if (update?.type === "message") {
          const text = await handleMessage(services, adapter, { ...update, provider });
          return adapter.acknowledge?.(text) ?? new Response(null, { status: 200 });
        }
        if (update?.type === "callback") {
          const text = await handleCallback(services, { ...update, provider });
          const response = await adapter.answer(update, text).catch(() => undefined);
          void flush().catch(() => {});
          if (response) return response;
        }
      } catch (error) {
        if (error instanceof InvalidSignature) return new Response(null, { status: 401 });
        if (error instanceof InvalidUpdate) return new Response(null, { status: 400 });
        throw error;
      }
      return new Response(null, { status: 200 });
    },
    flush,
  };
}

export type ChannelGateway = ReturnType<typeof createChannelGateway>;

async function verifyCurrentBinding(
  tx: Tx,
  message: ChannelSource & { chatId: string; actorId?: string },
  expected: Binding,
) {
  const current = await channelBinding(tx, message, true);
  if (current?.binding.id !== expected.binding.id || current.ownerId !== expected.ownerId)
    throw new BindingUnavailable();
}

async function handleMessage(
  services: BotServices,
  adapter: ChannelAdapter,
  message: IncomingMessage,
) {
  const match = message.inlineAck || message.guestQuestion ? null : linkCommand.exec(message.text);
  if (match || message.linkCode !== undefined) {
    const result = await redeemLink(services.db, message, message.linkCode ?? match?.[1] ?? "");
    if (!result) return;
    const text = {
      linked: "Kipivo Bot linked. Send a message here to start a run.",
      invalid: "This Kipivo link code is invalid or expired. Create a new code in Kipivo.",
      occupied: "This chat is already linked. Unlink it in Kipivo before linking again.",
    }[result];
    if (message.inlineAck) return text;
    await adapter.send(message.chatId, text).catch(() => {});
    return;
  }
  if (!message.text || message.text.startsWith("/")) return;
  const current = await channelBinding(services.db, message);
  if (!current) {
    if (message.provider !== "telegram" && message.guestQuestion)
      await handleGuest(services, message);
    return;
  }
  const { workspaceId, botId } = current.binding;
  try {
    const { runId } = await dispatchBotMessage(services, {
      workspaceId,
      botId,
      source: "external",
      content: message.text,
      channelBindingId: current.binding.id,
      async beforeDispatch(tx) {
        if (!(await claimUpdate(tx, message))) throw new DuplicateUpdate();
        await verifyCurrentBinding(tx, message, current);
      },
    });
    const text = runId ? "Kipivo run queued." : "Message saved in Kipivo.";
    if (message.inlineAck) return text;
    await adapter.send(message.chatId, text).catch(() => {});
  } catch (error) {
    if (error instanceof DuplicateUpdate || error instanceof BindingUnavailable) return;
    if (
      error instanceof ORPCError &&
      (error.code === "BAD_REQUEST" || error.code === "NOT_FOUND")
    ) {
      if (await services.db.transaction((tx) => claimUpdate(tx, message))) {
        const text = "Kipivo could not accept this message.";
        if (message.inlineAck) return text;
        await adapter.send(message.chatId, text).catch(() => {});
      }
      return;
    }
    throw error;
  }
}

async function handleGuest(services: BotServices, message: IncomingMessage) {
  const { db, realtime, cloud, gateway } = services;
  const address = { chatId: message.chatId, provider: message.provider };
  const current = await channelBinding(db, address);
  if (!current) return;
  const { botId, workspaceId, id: bindingId } = current.binding;
  const result = await db.transaction(async (tx) => {
    const bot = await lockWorkspaceBot(tx, workspaceId, botId);
    if (!bot || !(await claimUpdate(tx, message))) return;
    const verified = await channelBinding(tx, address, true);
    if (verified?.binding.id !== bindingId || verified.ownerId !== current.ownerId) return;
    const content = clip(message.text, 4_000);
    const question = await addBotMessage(tx, {
      botId,
      kind: "external_question",
      role: "system",
      content,
    });
    if (bot.runtimeMode === "cloud_pi" && cloud) {
      await enqueueCloudTurn(tx, {
        id: question.id,
        botId,
        workspaceId,
        source: "external",
        content,
        channelBindingId: bindingId,
        guestQuestion: true,
        isolated: true,
        dispatchAllowed: false,
      });
      return "cloud";
    }
    await queueChannelReply(tx, {
      botId,
      bindingId,
      messageId: question.id,
      text: translate("en", "channels.forwarded"),
    });
    return "forwarded";
  });
  if (!result) return;
  await realtime.changed(workspaceId);
  if (result === "cloud") cloud?.wake();
  else gateway.flushChannels();
}

async function findCallbackApproval(db: Db | Tx, callback: IncomingCallback, current: Binding) {
  if (!callback.action) return;
  const { approvalId } = callback.action;
  if (!(await ownsApprovalCard(db, current.binding.id, approvalId, callback.messageId))) return;
  const [approval] = await db
    .select()
    .from(approvals)
    .where(
      and(
        eq(approvals.id, approvalId),
        eq(approvals.workspaceId, current.binding.workspaceId),
        eq(approvals.botId, current.binding.botId),
      ),
    );
  return approval;
}

async function handleCallback(services: BotServices, callback: IncomingCallback) {
  const { db } = services;
  const action = callback.action;
  const unavailable = approvalUnavailable(callback.provider);
  const current = await channelBinding(db, callback);
  if (!action || !current) return unavailable;
  try {
    const result = await decideApproval(
      services,
      current.ownerId,
      {
        ...action,
        confirmTruncated: false,
      },
      {
        async beforeDecision(tx) {
          if (!(await claimUpdate(tx, callback))) throw new DuplicateUpdate();
          await verifyCurrentBinding(tx, callback, current);
          const approval = await findCallbackApproval(tx, callback, current);
          if (!approval) throw new BindingUnavailable();
          if (
            action.decision === "approve" &&
            approval.status === "pending" &&
            approval.payload.requiresTruncationConfirmation &&
            (!approval.expiresAt || approval.expiresAt > new Date())
          )
            throw new TruncatedReviewRequired();
        },
      },
    );
    return approvalStatusLabel(result.status);
  } catch (error) {
    if (error instanceof BindingUnavailable) return unavailable;
    if (
      error instanceof DuplicateUpdate ||
      error instanceof TruncatedReviewRequired ||
      (error instanceof ORPCError && error.status < 500)
    ) {
      const binding = await channelBinding(db, callback);
      if (binding?.binding.id !== current.binding.id) return unavailable;
      const persisted = await findCallbackApproval(db, callback, binding);
      if (!persisted) return unavailable;
      if (persisted.status !== "pending") return approvalStatusLabel(persisted.status);
      if (
        error instanceof TruncatedReviewRequired ||
        (error instanceof ORPCError && error.code === "TRUNCATED_DIFF_UNCONFIRMED")
      )
        return truncatedReview;
      return "Open Kipivo to review this approval.";
    }
    throw error;
  }
}
