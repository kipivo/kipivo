import { and, asc, eq, gt, isNull, lte, or, sql } from "drizzle-orm";
import type { Db, Tx } from "@kipivo/db/factory";
import { creditBuckets, creditLedger, creditReservations, workspaces } from "@kipivo/db/schema";

const validAt = (now: Date) =>
  and(
    lte(creditBuckets.startsAt, now),
    or(isNull(creditBuckets.expiresAt), gt(creditBuckets.expiresAt, now)),
  );

export async function lockBillingWorkspace(tx: Tx, workspaceId: string) {
  const [workspace] = await tx
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .for("no key update");
  if (!workspace) throw new Error("Billing workspace unavailable");
}

export class InsufficientCredits extends Error {
  constructor() {
    super("Insufficient hosted Credits");
  }
}

function validateAmount(amount: number) {
  if (!Number.isSafeInteger(amount) || amount < 0) throw new Error("Invalid credit amount");
}

export async function availableCredits(db: Db | Tx, workspaceId: string, now = new Date()) {
  const [row] = await db
    .select({
      available:
        sql<number>`coalesce(sum(${creditBuckets.available}) filter (where ${validAt(now)}), 0)`.mapWith(
          Number,
        ),
      refundDebt: sql<number>`coalesce(sum(${creditBuckets.refundDebt}), 0)`.mapWith(Number),
    })
    .from(creditBuckets)
    .where(eq(creditBuckets.workspaceId, workspaceId));
  const { available, refundDebt } = row ?? { available: 0, refundDebt: 0 };
  return { available: Math.max(0, available - refundDebt), refundDebt };
}

type Grant = {
  workspaceId: string;
  source: string;
  amount: number;
} & (
  | { kind: "monthly" | "timed"; startsAt: Date; expiresAt: Date }
  | { kind: "top_up"; purchaseAmount: number; currency: string }
);

export async function grantCredits(tx: Tx, grant: Grant) {
  validateAmount(grant.amount);
  if (!grant.amount) return;
  if (grant.kind !== "top_up" && !(grant.startsAt < grant.expiresAt)) {
    throw new Error("Invalid credit window");
  }
  if (
    grant.kind === "top_up" &&
    (!Number.isSafeInteger(grant.purchaseAmount) || grant.purchaseAmount < 1)
  ) {
    throw new Error("Invalid purchase amount");
  }

  await lockBillingWorkspace(tx, grant.workspaceId);
  const [bucket] = await tx
    .insert(creditBuckets)
    .values({
      workspaceId: grant.workspaceId,
      source: grant.source,
      kind: grant.kind,
      granted: grant.amount,
      available: grant.amount,
      ...(grant.kind === "top_up"
        ? { purchaseAmount: grant.purchaseAmount, currency: grant.currency }
        : { startsAt: grant.startsAt, expiresAt: grant.expiresAt }),
    })
    .onConflictDoNothing({ target: [creditBuckets.kind, creditBuckets.source] })
    .returning();
  if (bucket)
    await tx.insert(creditLedger).values({
      workspaceId: bucket.workspaceId,
      bucketId: bucket.id,
      kind: "grant",
      delta: bucket.granted,
    });
}

export async function reserveCredits(
  tx: Tx,
  workspaceId: string,
  id: string,
  amount: number,
  expiresAt: Date,
  now = new Date(),
) {
  validateAmount(amount);
  await lockBillingWorkspace(tx, workspaceId);
  const [existing] = await tx
    .select()
    .from(creditReservations)
    .where(eq(creditReservations.id, id));
  if (existing) {
    if (existing.workspaceId !== workspaceId || existing.amount !== amount || existing.finishedAt) {
      throw new Error("Credit reservation identity mismatch");
    }
    return;
  }
  const balance = await availableCredits(tx, workspaceId, now);
  if (balance.available < amount) throw new InsufficientCredits();
  const buckets = await tx
    .select()
    .from(creditBuckets)
    .where(
      and(eq(creditBuckets.workspaceId, workspaceId), validAt(now), gt(creditBuckets.available, 0)),
    )
    .orderBy(
      asc(creditBuckets.kind),
      sql`${creditBuckets.expiresAt} asc nulls last`,
      asc(creditBuckets.id),
    );
  let remaining = amount;
  const allocations = [];
  for (const bucket of buckets) {
    if (!remaining) break;
    const allocated = Math.min(bucket.available, remaining);
    allocations.push({ bucketId: bucket.id, amount: allocated });
    remaining -= allocated;
  }
  if (remaining) throw new InsufficientCredits();
  await tx.insert(creditReservations).values({ id, workspaceId, amount, allocations, expiresAt });
  for (const allocation of allocations) {
    await tx
      .update(creditBuckets)
      .set({
        available: sql`${creditBuckets.available} - ${allocation.amount}`,
      })
      .where(eq(creditBuckets.id, allocation.bucketId));
    await tx.insert(creditLedger).values({
      workspaceId,
      bucketId: allocation.bucketId,
      reservationId: id,
      kind: "reserve",
      delta: -allocation.amount,
    });
  }
}

export async function finishCredits(
  tx: Tx,
  workspaceId: string,
  id: string,
  charged: number,
  now = new Date(),
) {
  validateAmount(charged);
  await lockBillingWorkspace(tx, workspaceId);
  const [reservation] = await tx
    .select()
    .from(creditReservations)
    .where(
      and(
        eq(creditReservations.workspaceId, workspaceId),
        eq(creditReservations.id, id),
        isNull(creditReservations.finishedAt),
      ),
    );
  if (!reservation) return false;
  if (charged > reservation.amount) throw new Error("Usage exceeded the credit reservation");
  let remaining = charged;
  for (const allocation of reservation.allocations) {
    const used = Math.min(allocation.amount, remaining);
    remaining -= used;
    const released = allocation.amount - used;
    if (!released) continue;
    // Previously refunded portions are overwritten by this release, without recreating spendable funds.
    await tx
      .update(creditBuckets)
      .set({
        available: sql`${creditBuckets.available} + greatest(0, ${released} - ${creditBuckets.refundDebt})`,
        refundDebt: sql`greatest(0, ${creditBuckets.refundDebt} - ${released})`,
      })
      .where(eq(creditBuckets.id, allocation.bucketId));
    await tx.insert(creditLedger).values({
      workspaceId,
      bucketId: allocation.bucketId,
      reservationId: id,
      kind: "release",
      delta: released,
    });
  }
  await tx
    .update(creditReservations)
    .set({ charged, finishedAt: now })
    .where(eq(creditReservations.id, id));
  return true;
}

export async function refundTopUp(tx: Tx, source: string, currency: string, refundedMinor: number) {
  validateAmount(refundedMinor);
  const filter = and(eq(creditBuckets.kind, "top_up"), eq(creditBuckets.source, source));
  const [purchase] = await tx
    .select({ workspaceId: creditBuckets.workspaceId })
    .from(creditBuckets)
    .where(filter);
  if (!purchase) return false;
  await lockBillingWorkspace(tx, purchase.workspaceId);
  const [bucket] = await tx.select().from(creditBuckets).where(filter);
  if (
    !bucket ||
    !bucket.purchaseAmount ||
    currency !== bucket.currency ||
    refundedMinor > bucket.purchaseAmount
  ) {
    throw new Error("Refund does not match the original credit purchase");
  }
  const total = Number(
    (BigInt(bucket.granted) * BigInt(refundedMinor)) / BigInt(bucket.purchaseAmount),
  );
  if (total <= bucket.refunded) return true;
  const delta = total - bucket.refunded;
  const availableDebit = Math.min(bucket.available, delta);
  await tx
    .update(creditBuckets)
    .set({
      available: bucket.available - availableDebit,
      refunded: total,
      refundDebt: bucket.refundDebt + (delta - availableDebit),
    })
    .where(eq(creditBuckets.id, bucket.id));
  await tx.insert(creditLedger).values({
    workspaceId: bucket.workspaceId,
    bucketId: bucket.id,
    kind: "refund",
    delta: -delta,
  });
  return true;
}

export async function debitCredits(tx: Tx, workspaceId: string, amount: number, now = new Date()) {
  const id = Bun.randomUUIDv7();
  await reserveCredits(tx, workspaceId, id, amount, now, now);
  await finishCredits(tx, workspaceId, id, amount, now);
}
