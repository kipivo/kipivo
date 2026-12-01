import { ORPCError } from "@orpc/server";
import { eq } from "drizzle-orm";
import type { Db, Tx } from "@kipivo/db/factory";
import {
  sandboxBillingLeases,
  usageLedger,
  workspaces,
  type sandboxComputers,
} from "@kipivo/db/schema";
import {
  finishCredits,
  InsufficientCredits,
  lockBillingWorkspace,
  reserveCredits,
} from "./credits";
import { checkEntitlement } from "./entitlements";

type Computer = Pick<typeof sandboxComputers.$inferSelect, "id" | "workspaceId">;
type Lease = typeof sandboxBillingLeases.$inferSelect;
const termSeconds = 5 * 60;
export const renewBeforeMs = 60_000;

export function createSandboxMeter(db: Db, rate: number) {
  async function current(tx: Tx, computerId: string) {
    const [lease] = await tx
      .select()
      .from(sandboxBillingLeases)
      .where(eq(sandboxBillingLeases.computerId, computerId));
    return lease;
  }
  async function settle(tx: Tx, lease: Lease, workspaceId: string, now: Date) {
    const until = Math.min(now.getTime(), lease.expiresAt.getTime());
    const seconds = Math.max(0, Math.ceil((until - lease.startsAt.getTime()) / 1000));
    const [usage] = await tx
      .select()
      .from(usageLedger)
      .where(eq(usageLedger.id, lease.reservationId));
    if (!usage) throw new Error("Sandbox meter unavailable");
    const charge = seconds * (usage.estimatedMicrocents / usage.sandboxSeconds);
    await finishCredits(tx, workspaceId, lease.reservationId, charge, now);
    await tx
      .update(usageLedger)
      .set({
        sandboxSeconds: seconds,
        estimatedMicrocents: charge,
        settledAt: now,
      })
      .where(eq(usageLedger.id, lease.reservationId));
    await tx
      .delete(sandboxBillingLeases)
      .where(eq(sandboxBillingLeases.computerId, lease.computerId));
  }

  return {
    async start(computer: Computer, now = new Date()) {
      return db.transaction(async (tx) => {
        await lockBillingWorkspace(tx, computer.workspaceId);
        const lease = await current(tx, computer.id);
        if (lease && lease.expiresAt.getTime() > now.getTime() + renewBeforeMs)
          return lease.expiresAt;
        if (lease) await settle(tx, lease, computer.workspaceId, now);
        if (!(await checkEntitlement(tx, computer.workspaceId, "sandbox", termSeconds))) {
          throw new ORPCError("SERVICE_UNAVAILABLE");
        }
        const [workspace] = await tx
          .select({ userId: workspaces.ownerId })
          .from(workspaces)
          .where(eq(workspaces.id, computer.workspaceId));
        if (!workspace) throw new ORPCError("NOT_FOUND");
        const id = Bun.randomUUIDv7();
        const expiresAt = new Date(now.getTime() + termSeconds * 1000);
        try {
          await reserveCredits(tx, computer.workspaceId, id, termSeconds * rate, expiresAt, now);
        } catch (error) {
          if (error instanceof InsufficientCredits)
            throw new ORPCError("BILLING_CREDITS_EXHAUSTED", { status: 409 });
          throw error;
        }
        await tx.insert(usageLedger).values({
          ...workspace,
          id,
          workspaceId: computer.workspaceId,
          provider: "fly",
          model: "sandbox",
          billingSource: "hosted",
          sandboxSeconds: termSeconds,
          estimatedMicrocents: termSeconds * rate,
          createdAt: now,
        });
        await tx.insert(sandboxBillingLeases).values({
          computerId: computer.id,
          reservationId: id,
          startsAt: now,
          expiresAt,
        });
        return expiresAt;
      });
    },
    async stop(computer: Computer, now = new Date()) {
      await db.transaction(async (tx) => {
        await lockBillingWorkspace(tx, computer.workspaceId);
        const lease = await current(tx, computer.id);
        if (lease) await settle(tx, lease, computer.workspaceId, now);
      });
    },
  };
}

export type SandboxMeter = ReturnType<typeof createSandboxMeter>;
