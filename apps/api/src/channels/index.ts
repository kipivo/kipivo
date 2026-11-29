import { ORPCError } from "@orpc/server";
import { and, eq } from "drizzle-orm";
import { decideApproval } from "../bots/bot-approvals";
import { dispatchBotMessage, type BotServices } from "../bots/bots";
import type { Db, Tx } from "../db";
import { approvals } from "../db/schema";
import {
  channelBinding,
  claimUpdate,
  createLinkChallenge,
  listBindings,
  redeemLink,
  removeBinding,
} from "./bindings";
import {
  approvalStatusLabel,
  flushChannelOutbox,
  ownsApprovalCard,
  truncatedReview,
} from "./outbox";
import {
  createTelegramAdapter,
  InvalidUpdate,
  type ChannelAdapter,
  type ChannelCallback,
  type ChannelMessage,
  type TelegramOptions,
} from "./telegram";

export { flushChannelOutbox, queueChannelApproval, queueChannelReply } from "./outbox";

const unavailable = "This approval is unavailable for your Telegram account or chat.";
const linkCommand = /^\/kipivo_link(?:\s+(\S+))?\s*$/;
type Binding = NonNullable<Awaited<ReturnType<typeof channelBinding>>>;

class DuplicateUpdate extends Error {}
class BindingUnavailable extends Error {}
class TruncatedReviewRequired extends Error {}

export function createChannelGateway(services: BotServices, options: TelegramOptions) {
  const { db } = services;
  const adapter = createTelegramAdapter(options);
  let delivery: Promise<void> | undefined;
  function flush() {
    if (!adapter) return Promise.resolve();
    return (delivery ??= flushChannelOutbox(db, adapter).finally(() => {
      delivery = undefined;
    }));
  }
  return {
    list: (userId: string, { botId }: { botId: string }) => listBindings(db, userId, botId),
    bind(userId: string, { botId }: { botId: string }) {
      if (!adapter) throw new ORPCError("SERVICE_UNAVAILABLE");
      return createLinkChallenge(db, userId, botId);
    },
    unbind: (userId: string, { bindingId }: { bindingId: string }) =>
      removeBinding(db, userId, bindingId),
    async webhook(request: Request) {
      if (!adapter) return new Response(null, { status: 404 });
      if (!adapter.authenticate(request)) return new Response(null, { status: 401 });
      try {
        const update = await adapter.readUpdate(request);
        if (update?.type === "message") await handleMessage(services, adapter, update);
        if (update?.type === "callback") {
          const text = await handleCallback(services, update);
          // A duplicate update still gets a callback answer while Telegram accepts the query ID.
          await adapter.answer(update.callbackId, text).catch(() => {});
          void flush().catch(() => {});
        }
      } catch (error) {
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
  message: ChannelMessage | ChannelCallback,
  expected: Binding,
) {
  const current = await channelBinding(tx, message, true);
  if (current?.binding.id !== expected.binding.id || current.ownerId !== expected.ownerId)
    throw new BindingUnavailable();
}

async function handleMessage(
  services: BotServices,
  adapter: ChannelAdapter,
  message: ChannelMessage,
) {
  const match = linkCommand.exec(message.text);
  if (match) {
    const result = await redeemLink(services.db, message, match[1] ?? "");
    if (!result) return;
    const text = {
      linked: "Kipivo Bot linked. Send a message here to start a run.",
      invalid: "This Kipivo link code is invalid or expired. Create a new code in Kipivo.",
      occupied: "This chat is already linked. Unlink it in Kipivo before linking again.",
    }[result];
    await adapter.send(message.chatId, text).catch(() => {});
    return;
  }
  if (!message.text || message.text.startsWith("/")) return;
  const current = await channelBinding(services.db, message);
  if (!current) return;
  const { workspaceId, botId } = current.binding;
  try {
    const { runId } = await dispatchBotMessage(services, {
      workspaceId,
      botId,
      source: "external",
      content: message.text,
      async beforeDispatch(tx) {
        if (!(await claimUpdate(tx, message))) throw new DuplicateUpdate();
        await verifyCurrentBinding(tx, message, current);
      },
    });
    await adapter
      .send(message.chatId, runId ? "Kipivo run queued." : "Message saved in Kipivo.")
      .catch(() => {});
  } catch (error) {
    if (error instanceof DuplicateUpdate || error instanceof BindingUnavailable) return;
    if (
      error instanceof ORPCError &&
      (error.code === "BAD_REQUEST" || error.code === "NOT_FOUND")
    ) {
      if (await services.db.transaction((tx) => claimUpdate(tx, message)))
        await adapter.send(message.chatId, "Kipivo could not accept this message.").catch(() => {});
      return;
    }
    throw error;
  }
}

async function findCallbackApproval(db: Db | Tx, callback: ChannelCallback, current: Binding) {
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

async function handleCallback(services: BotServices, callback: ChannelCallback) {
  const { db } = services;
  const action = callback.action;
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
