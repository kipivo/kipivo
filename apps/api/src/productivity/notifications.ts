import { quietHours, type RpcInput } from "@kipivo/protocol";
import { ORPCError } from "@orpc/server";
import { and, count, desc, eq, isNull, lt, sql } from "drizzle-orm";
import { requireWorkspaceAccess } from "../access";
import type { Db } from "@kipivo/db/factory";
import { notifications, userPreferences, workspaces } from "@kipivo/db/schema";
import type { z } from "zod";

type QuietHours = z.infer<typeof quietHours>;
const scoped = (userId: string, workspaceId: string) =>
  and(eq(notifications.userId, userId), eq(notifications.workspaceId, workspaceId));

export function isQuiet(hours: QuietHours | null, now = new Date()) {
  if (!hours) return false;
  const time = new Intl.DateTimeFormat("en-GB", {
    timeZone: hours.timezone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(now);
  return hours.start < hours.end
    ? time >= hours.start && time < hours.end
    : time >= hours.start || time < hours.end;
}

export async function getQuiet(db: Db, userId: string) {
  const [row] = await db
    .select({
      start: userPreferences.quietHoursStart,
      end: userPreferences.quietHoursEnd,
      timezone: userPreferences.quietTimezone,
    })
    .from(userPreferences)
    .where(eq(userPreferences.userId, userId));
  return quietHours.safeParse(row).data ?? null;
}

export async function saveQuiet(db: Db, userId: string, hours: QuietHours | null) {
  const values = {
    quietHoursStart: hours?.start ?? null,
    quietHoursEnd: hours?.end ?? null,
    quietTimezone: hours?.timezone ?? null,
  };
  await db
    .insert(userPreferences)
    .values({ userId, ...values })
    .onConflictDoUpdate({
      target: userPreferences.userId,
      set: values,
    });
  return hours;
}

export async function listNotifications(
  db: Db,
  userId: string,
  { workspaceId, before, limit = 20 }: RpcInput["notifications"]["list"],
) {
  await requireWorkspaceAccess(db, userId, workspaceId);
  const where = scoped(userId, workspaceId);
  const [rows, [unread]] = await Promise.all([
    db
      .select()
      .from(notifications)
      .where(and(where, before ? lt(notifications.id, before) : undefined))
      .orderBy(desc(notifications.id))
      .limit(limit + 1),
    db
      .select({ count: count() })
      .from(notifications)
      .where(and(where, isNull(notifications.readAt))),
  ]);
  return {
    items: rows.slice(0, limit).map(({ id, kind, title, body, targetPath, readAt, createdAt }) => ({
      id,
      kind,
      title,
      body,
      targetPath,
      readAt: readAt?.toISOString() ?? null,
      createdAt: createdAt.toISOString(),
    })),
    unread: unread?.count ?? 0,
    nextCursor: rows.length > limit ? rows[limit - 1]!.id : null,
  };
}

export async function markNotifications(db: Db, userId: string, workspaceId: string, id?: string) {
  await requireWorkspaceAccess(db, userId, workspaceId);
  const updated = await db
    .update(notifications)
    .set({ readAt: sql`coalesce(${notifications.readAt}, now())` })
    .where(
      and(
        scoped(userId, workspaceId),
        id ? eq(notifications.id, id) : isNull(notifications.readAt),
      ),
    )
    .returning({ id: notifications.id });
  if (id && !updated.length) throw new ORPCError("NOT_FOUND");
  return {};
}

type Notice = Pick<
  typeof notifications.$inferInsert,
  "workspaceId" | "eventKey" | "kind" | "title" | "body" | "targetPath"
>;

export async function saveNotification(
  db: Db,
  notice: Notice,
  changed?: (workspaceId: string) => Promise<unknown>,
) {
  const [owner] = await db
    .select({ userId: workspaces.ownerId })
    .from(workspaces)
    .where(eq(workspaces.id, notice.workspaceId));
  if (!owner) return;
  const [saved] = await db
    .insert(notifications)
    .values({ ...notice, userId: owner.userId })
    .onConflictDoNothing()
    .returning({ id: notifications.id });
  if (saved) await changed?.(notice.workspaceId);
  return { userId: owner.userId, inserted: !!saved };
}
