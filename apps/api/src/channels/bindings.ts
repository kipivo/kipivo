import { randomBytes } from "node:crypto";
import { ORPCError } from "@orpc/server";
import { and, asc, eq, gt, inArray, isNull, lte } from "drizzle-orm";
import { ownedBot } from "../bots/bots";
import type { Db, Tx } from "../db";
import {
  bots,
  channelBindings,
  channelLinkChallenges,
  channelUpdateReceipts,
  workspaces,
} from "../db/schema";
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
    .select({ binding: channelBindings, ownerId: workspaces.ownerId })
    .from(channelBindings)
    .innerJoin(workspaces, eq(workspaces.id, channelBindings.workspaceId))
    .innerJoin(bots, and(eq(bots.id, channelBindings.botId), eq(bots.workspaceId, workspaces.id)))
    .where(
      and(
        eq(channelBindings.provider, address.provider),
        eq(channelBindings.chatId, address.chatId),
        address.actorId === undefined ? undefined : eq(channelBindings.actorId, address.actorId),
        isNull(bots.deletedAt),
      ),
    );
  const [row] = lock ? await query.for("key share", { of: channelBindings }) : await query;
  return row;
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
    const bot = await ownedBot(tx, ownerId, botId);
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
      .innerJoin(workspaces, eq(workspaces.id, bots.workspaceId))
      .where(
        and(
          eq(bots.id, challenge.botId),
          eq(bots.workspaceId, challenge.workspaceId),
          eq(workspaces.ownerId, challenge.ownerId),
          isNull(bots.deletedAt),
        ),
      )
      .for("share", { of: bots });
    if (!bot) return "invalid" as const;
    const [binding] = await tx
      .insert(channelBindings)
      .values({
        workspaceId: challenge.workspaceId,
        botId: challenge.botId,
        provider: message.provider,
        chatId: message.chatId,
        actorId: message.actorId,
        label: message.label,
      })
      .onConflictDoNothing({ target: [channelBindings.provider, channelBindings.chatId] })
      .returning({ id: channelBindings.id });
    return binding ? ("linked" as const) : ("occupied" as const);
  });
}

export async function removeBinding(db: Db, userId: string, bindingId: string) {
  const [binding] = await db
    .delete(channelBindings)
    .where(
      and(
        eq(channelBindings.id, bindingId),
        inArray(
          channelBindings.workspaceId,
          db.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.ownerId, userId)),
        ),
      ),
    )
    .returning({ id: channelBindings.id });
  if (!binding) throw new ORPCError("NOT_FOUND");
  return {};
}
