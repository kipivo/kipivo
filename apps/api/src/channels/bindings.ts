import { randomBytes } from "node:crypto";
import { ORPCError } from "@orpc/server";
import { and, asc, eq, gt, isNull, lte } from "drizzle-orm";
import { ownedBot, permitsRole, requireWorkspaceAccess, workspaceMembership } from "../access";
import type { Db, Tx } from "@kipivo/db/factory";
import {
  bots,
  channelBindings,
  channelLinkChallenges,
  channelUpdateReceipts,
  workspaceMembers,
} from "@kipivo/db/schema";
import { digest, type ChannelMessage, type ChannelAddress, type ChannelProvider } from "./adapter";

export type ChannelSource = { provider: ChannelProvider };

const challengeLifetimeMs = 5 * 60_000;

export async function claimUpdate(tx: Tx, update: ChannelSource & { updateId: string }) {
  const [receipt] = await tx
    .insert(channelUpdateReceipts)
    .values({ provider: update.provider, updateId: update.updateId })
    .onConflictDoNothing()
    .returning({ updateId: channelUpdateReceipts.updateId });
  return Boolean(receipt);
}

export async function channelBinding(
  db: Db | Tx,
  address: ChannelSource & { chatId: string; actorId?: ChannelAddress["actorId"] },
  lock = false,
) {
  const query = db
    .select({
      binding: channelBindings,
      ownerId: workspaceMembers.userId,
      role: workspaceMembers.role,
    })
    .from(channelBindings)
    .innerJoin(
      workspaceMembers,
      workspaceMembership(channelBindings.authorizedUserId, channelBindings.workspaceId),
    )
    .innerJoin(
      bots,
      and(eq(bots.id, channelBindings.botId), eq(bots.workspaceId, channelBindings.workspaceId)),
    )
    .where(
      and(
        eq(channelBindings.provider, address.provider),
        eq(channelBindings.chatId, address.chatId),
        address.actorId === undefined ? undefined : eq(channelBindings.actorId, address.actorId),
        isNull(bots.deletedAt),
      ),
    );
  const [row] = lock
    ? await query.for("share", { of: [channelBindings, workspaceMembers] })
    : await query;
  if (row && permitsRole(row.role, "maintainer")) return row;
}

export async function listBindings(db: Db, userId: string, botId: string) {
  const bot = await ownedBot(db, userId, botId);
  const rows = await db
    .select({
      id: channelBindings.id,
      workspaceId: channelBindings.workspaceId,
      botId: channelBindings.botId,
      chatId: channelBindings.chatId,
      provider: channelBindings.provider,
      label: channelBindings.label,
      createdAt: channelBindings.createdAt,
    })
    .from(channelBindings)
    .where(and(eq(channelBindings.botId, bot.id), eq(channelBindings.workspaceId, bot.workspaceId)))
    .orderBy(asc(channelBindings.createdAt), asc(channelBindings.id));
  return rows.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() }));
}

export async function createLinkChallenge(
  db: Db,
  ownerId: string,
  botId: string,
  provider: ChannelProvider,
) {
  const code = randomBytes(16).toString("base64url");
  const now = new Date();
  const expiresAt = new Date(now.getTime() + challengeLifetimeMs);
  await db.transaction(async (tx) => {
    const bot = await ownedBot(tx, ownerId, botId, true, "maintainer");
    await tx
      .delete(channelLinkChallenges)
      .where(
        and(eq(channelLinkChallenges.botId, bot.id), lte(channelLinkChallenges.expiresAt, now)),
      );
    await tx.insert(channelLinkChallenges).values({
      codeHash: digest(code).toString("hex"),
      provider,
      ownerId,
      botId: bot.id,
      workspaceId: bot.workspaceId,
      expiresAt,
    });
  });
  return { code, expiresAt: expiresAt.toISOString() };
}

export async function redeemLink(db: Db, message: ChannelMessage & ChannelSource, code: string) {
  return db.transaction(async (tx) => {
    if (!(await claimUpdate(tx, message))) return;
    if (!/^[A-Za-z0-9_-]{22}$/.test(code)) return "invalid" as const;
    const [challenge] = await tx
      .delete(channelLinkChallenges)
      .where(
        and(
          eq(channelLinkChallenges.provider, message.provider),
          eq(channelLinkChallenges.codeHash, digest(code).toString("hex")),
          gt(channelLinkChallenges.expiresAt, new Date()),
        ),
      )
      .returning();
    if (!challenge) return "invalid" as const;
    const [bot] = await tx
      .select({ id: bots.id })
      .from(bots)
      .where(
        and(
          eq(bots.id, challenge.botId),
          eq(bots.workspaceId, challenge.workspaceId),
          isNull(bots.deletedAt),
        ),
      )
      .for("share", { of: bots });
    if (!bot) return "invalid" as const;
    try {
      await requireWorkspaceAccess(
        tx,
        challenge.ownerId,
        challenge.workspaceId,
        "maintainer",
        true,
      );
    } catch (error) {
      if (error instanceof ORPCError && error.status < 500) return "invalid" as const;
      throw error;
    }
    const [binding] = await tx
      .insert(channelBindings)
      .values({
        workspaceId: challenge.workspaceId,
        botId: challenge.botId,
        provider: message.provider,
        chatId: message.chatId,
        actorId: message.actorId,
        authorizedUserId: challenge.ownerId,
        label: message.label,
      })
      .onConflictDoNothing({ target: [channelBindings.provider, channelBindings.chatId] })
      .returning({ id: channelBindings.id });
    return binding ? ("linked" as const) : ("occupied" as const);
  });
}

export async function removeBinding(db: Db, userId: string, bindingId: string) {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ workspaceId: channelBindings.workspaceId })
      .from(channelBindings)
      .where(eq(channelBindings.id, bindingId));
    if (!row) throw new ORPCError("NOT_FOUND");
    await requireWorkspaceAccess(tx, userId, row.workspaceId, "maintainer", true);
    await tx.delete(channelBindings).where(eq(channelBindings.id, bindingId));
    return {};
  });
}
