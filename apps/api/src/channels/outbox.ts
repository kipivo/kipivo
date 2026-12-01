import { and, asc, eq, isNull, notInArray, sql } from "drizzle-orm";
import { workspaceMembership } from "../access";
import type { Db, Tx } from "@kipivo/db/factory";
import {
  approvals,
  bots,
  channelBindings,
  channelOutbox,
  workspaceMembers,
} from "@kipivo/db/schema";
import { channelProvider } from "@kipivo/protocol";
import { ChannelRequestError, type ChannelAdapter, type ChannelProvider } from "./adapter";

export type ChannelApproval = Pick<
  typeof approvals.$inferSelect,
  "id" | "botId" | "workspaceId" | "kind" | "payload" | "status" | "expiresAt"
>;
const batchSize = 10;
const approvalKey = (id: string, status: ChannelApproval["status"]) => `approval:${id}:${status}`;

async function enqueue(
  tx: Tx,
  botId: string,
  eventKey: string,
  text: string,
  approval?: ChannelApproval,
  bindingId?: string,
) {
  const bindings = await tx
    .select({ id: channelBindings.id })
    .from(channelBindings)
    .innerJoin(
      workspaceMembers,
      workspaceMembership(
        channelBindings.authorizedUserId,
        channelBindings.workspaceId,
        "maintainer",
      ),
    )
    .innerJoin(
      bots,
      and(eq(bots.id, channelBindings.botId), eq(bots.workspaceId, channelBindings.workspaceId)),
    )
    .where(
      and(
        eq(channelBindings.botId, botId),
        bindingId ? eq(channelBindings.id, bindingId) : undefined,
        approval ? eq(channelBindings.workspaceId, approval.workspaceId) : undefined,
        isNull(bots.deletedAt),
      ),
    )
    .for("share", { of: [channelBindings, workspaceMembers] });
  if (bindings.length === 0) return;
  await tx
    .insert(channelOutbox)
    .values(
      bindings.map(({ id: bindingId }) => ({
        bindingId,
        eventKey,
        text,
        approvalId: approval?.id,
      })),
    )
    .onConflictDoNothing({ target: [channelOutbox.bindingId, channelOutbox.eventKey] });
}

export function queueChannelApproval(tx: Tx, approval: ChannelApproval) {
  if (!approval.botId || approval.kind === "agent_question" || approval.kind === "plan_review")
    return Promise.resolve();
  return enqueue(tx, approval.botId, approvalKey(approval.id, approval.status), "", approval);
}

export async function queueChannelReply(
  tx: Tx,
  reply: { botId: string; messageId: string; text: string; bindingId?: string },
) {
  if (reply.text.trim())
    await enqueue(
      tx,
      reply.botId,
      `reply:${reply.messageId}`,
      reply.text,
      undefined,
      reply.bindingId,
    );
}

export function approvalStatusLabel(status: ChannelApproval["status"]) {
  switch (status) {
    case "pending":
      return "Approval still pending.";
    case "approved":
      return "Approval approved.";
    case "rejected":
      return "Approval rejected.";
    case "resolved_locally":
      return "Approval resolved in the terminal.";
    case "expired":
      return "Approval expired.";
  }
}

export const truncatedReview = "This diff is truncated. Review and confirm it in Kipivo.";

function approvalText(approval: ChannelApproval, pending: boolean) {
  const { kind, payload } = approval;
  const heading = pending ? "Kipivo approval requested" : `Kipivo approval ${approval.status}`;
  const instruction =
    pending && payload.requiresTruncationConfirmation ? `\n${truncatedReview}` : "";
  const target =
    kind === "merge_diff" ? "Merge diff" : `${kind.replaceAll("_", " ")}: ${payload.target.value}`;
  return `${heading}${instruction}\n${target}${payload.description ? `\n${payload.description}` : ""}`;
}

export async function flushChannelOutbox(
  db: Db,
  provider: ChannelProvider,
  adapter: ChannelAdapter,
) {
  const attempted: string[] = [];
  for (let i = 0; i < batchSize; i++) {
    const id = await flushOne(db, provider, adapter, attempted);
    if (!id) return;
    attempted.push(id);
  }
}

async function flushOne(
  db: Db,
  provider: ChannelProvider,
  adapter: ChannelAdapter,
  attempted: string[],
) {
  return db.transaction(async (tx) => {
    // Serialize delivery across API instances while allowing each row to commit independently.
    const [lock] = await tx.execute<{ acquired: boolean }>(
      sql`select pg_try_advisory_xact_lock(719293902, ${channelProvider.options.indexOf(provider) + 1}::int) as acquired`,
    );
    if (!lock?.acquired) return;
    const [selected] = await tx
      .select({ row: channelOutbox })
      .from(channelOutbox)
      .innerJoin(channelBindings, eq(channelBindings.id, channelOutbox.bindingId))
      .where(
        and(
          eq(channelBindings.provider, provider),
          isNull(channelOutbox.deliveredAt),
          attempted.length ? notInArray(channelOutbox.id, attempted) : undefined,
        ),
      )
      .orderBy(asc(channelOutbox.createdAt), asc(channelOutbox.id))
      .limit(1);
    if (!selected) return;
    const candidate = selected.row;
    const [binding] = await tx
      .select({
        chatId: channelBindings.chatId,
        botId: channelBindings.botId,
        workspaceId: channelBindings.workspaceId,
      })
      .from(channelBindings)
      .innerJoin(
        workspaceMembers,
        workspaceMembership(
          channelBindings.authorizedUserId,
          channelBindings.workspaceId,
          "maintainer",
        ),
      )
      .innerJoin(
        bots,
        and(eq(bots.id, channelBindings.botId), eq(bots.workspaceId, channelBindings.workspaceId)),
      )
      .where(
        and(
          eq(channelBindings.id, candidate.bindingId),
          eq(channelBindings.provider, provider),
          isNull(bots.deletedAt),
        ),
      )
      .for("share", { of: [channelBindings, workspaceMembers] });
    try {
      const sentMessageId = binding && (await deliver(tx, adapter, candidate, binding));
      await tx
        .update(channelOutbox)
        .set({ deliveredAt: new Date(), sentMessageId: sentMessageId ?? null })
        .where(eq(channelOutbox.id, candidate.id));
    } catch (error) {
      if (!(error instanceof ChannelRequestError) || ![400, 403].includes(error.errorCode))
        return candidate.id;
      // A removed bot or an invalid chat cannot receive this message.
      await tx
        .update(channelOutbox)
        .set({ deliveredAt: new Date() })
        .where(eq(channelOutbox.id, candidate.id));
    }
    return candidate.id;
  });
}

async function deliver(
  tx: Tx,
  adapter: ChannelAdapter,
  row: typeof channelOutbox.$inferSelect,
  binding: { chatId: string; workspaceId: string; botId: string },
) {
  if (!row.approvalId) return adapter.send(binding.chatId, row.text);
  const [approval] = await tx
    .select()
    .from(approvals)
    .where(
      and(
        eq(approvals.id, row.approvalId),
        eq(approvals.workspaceId, binding.workspaceId),
        eq(approvals.botId, binding.botId),
      ),
    );
  if (!approval || row.eventKey !== approvalKey(approval.id, approval.status)) return;
  if (approval.status === "pending") {
    if (approval.expiresAt && approval.expiresAt <= new Date()) return;
    return adapter.send(binding.chatId, approvalText(approval, true), {
      approvalId: approval.id,
      canApprove: !approval.payload.requiresTruncationConfirmation,
    });
  }
  const [card] = await tx
    .select({ messageId: channelOutbox.sentMessageId })
    .from(channelOutbox)
    .where(
      and(
        eq(channelOutbox.bindingId, row.bindingId),
        eq(channelOutbox.eventKey, approvalKey(approval.id, "pending")),
      ),
    );
  const text = approvalText(approval, false);
  if (!card?.messageId) return adapter.send(binding.chatId, text);
  try {
    await adapter.edit(binding.chatId, card.messageId, text);
  } catch (error) {
    if (!(error instanceof ChannelRequestError) || error.errorCode !== 400) throw error;
    if (!error.unchanged) return adapter.send(binding.chatId, text);
  }
  return card.messageId;
}

export async function ownsApprovalCard(
  tx: Db | Tx,
  bindingId: string,
  approvalId: string,
  messageId: string,
) {
  const [card] = await tx
    .select({ id: channelOutbox.id })
    .from(channelOutbox)
    .where(
      and(
        eq(channelOutbox.bindingId, bindingId),
        eq(channelOutbox.eventKey, approvalKey(approvalId, "pending")),
        eq(channelOutbox.approvalId, approvalId),
        eq(channelOutbox.sentMessageId, messageId),
      ),
    );
  return Boolean(card);
}
