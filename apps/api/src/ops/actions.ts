import { ORPCError } from "@orpc/server";
import { and, eq, gte, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { billingEnabled, monthStart } from "../billing/entitlements";
import {
  debitCredits,
  grantCredits,
  InsufficientCredits,
  lockBillingWorkspace,
} from "../billing/credits";
import type { Db } from "@kipivo/db/factory";
import { opsAuditLogs, projects, routines, runs, tasks, user } from "@kipivo/db/schema";
import type { Realtime } from "../realtime";
import { transitionRun } from "../runs";
import type { RunnerGateway } from "../runners/runner-gateway";
import { freezeAccount } from "./freeze";

const target = z.uuid();
const reason = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .refine(
    (value) =>
      !Array.from(value).some((character) => {
        const code = character.charCodeAt(0);
        return (code < 32 && code !== 9 && code !== 10) || code === 127;
      }),
  );
const base = { targetId: target, reason };
export const opsAction = z.discriminatedUnion("action", [
  z.strictObject({
    ...base,
    action: z.enum(["freeze", "unfreeze", "cancel_run", "pause_routine"]),
  }),
  z.strictObject({
    ...base,
    action: z.enum(["grant_credits", "debit_credits"]),
    microcents: z.number().int().positive(),
  }),
]);

export async function applyOpsAction(
  db: Db,
  realtime: Realtime,
  gateway: RunnerGateway,
  actor: { id: string; email: string },
  input: z.infer<typeof opsAction>,
  caps: { single: number; monthly: number },
) {
  const { targetId, action, reason } = input;
  const out = await db.transaction(async (tx) => {
    const [operator] = await tx
      .select({ frozenAt: user.frozenAt })
      .from(user)
      .where(eq(user.id, actor.id))
      .for("share");
    if (!operator || operator.frozenAt) throw new ORPCError("FORBIDDEN");
    const entry = { actorUserId: actor.id, actorEmail: actor.email, action, reason, targetId };
    if (action === "freeze" || action === "unfreeze") {
      if (actor.id === targetId) throw new ORPCError("BAD_REQUEST");
      const runnerIds = await freezeAccount(tx, targetId, action === "freeze");
      await tx.insert(opsAuditLogs).values({
        ...entry,
        targetKind: "account",
        metadata: sql`${JSON.stringify({ runnerIds })}::text::jsonb`,
      });
      return { runnerIds };
    }
    if (action === "pause_routine") {
      const [row] = await tx
        .update(routines)
        .set({ enabled: false, nextRunAt: null })
        .where(and(eq(routines.id, targetId), isNull(routines.deletedAt)))
        .returning({ workspaceId: routines.workspaceId });
      if (!row) throw new ORPCError("NOT_FOUND");
      await tx.insert(opsAuditLogs).values({ ...entry, targetKind: "routine", metadata: {} });
      return { workspaceId: row.workspaceId };
    }
    if (action === "cancel_run") {
      const [row] = await tx
        .select({ runId: runs.id, status: runs.status, workspaceId: projects.workspaceId })
        .from(runs)
        .innerJoin(tasks, eq(tasks.id, runs.taskId))
        .innerJoin(projects, eq(projects.id, tasks.projectId))
        .where(eq(runs.id, targetId))
        .for("no key update", { of: runs });
      if (!row) throw new ORPCError("NOT_FOUND");
      if (row.status !== "queued" && row.status !== "dispatching" && row.status !== "running")
        throw new ORPCError("CONFLICT");
      const run = await transitionRun(
        tx,
        targetId,
        row.status,
        row.status === "queued" ? "cancelled" : "cancelling",
        { errorCode: null, dispatchDeadline: null },
      );
      if (!run) throw new ORPCError("CONFLICT");
      await tx.insert(opsAuditLogs).values({ ...entry, targetKind: "run", metadata: {} });
      return { workspaceId: row.workspaceId, runId: row.runId, runnerId: run.runnerId };
    }
    if (!("microcents" in input) || !(await billingEnabled(tx))) throw new ORPCError("BAD_REQUEST");
    const { microcents } = input;
    await lockBillingWorkspace(tx, targetId);
    const now = new Date();
    const [usage] = await tx
      .select({
        total:
          sql<number>`coalesce(sum((${opsAuditLogs.metadata}->>'microcents')::bigint), 0)`.mapWith(
            Number,
          ),
      })
      .from(opsAuditLogs)
      .where(
        and(
          eq(opsAuditLogs.targetId, targetId),
          eq(opsAuditLogs.targetKind, "workspace"),
          gte(opsAuditLogs.createdAt, monthStart(now)),
        ),
      );
    if (microcents > caps.single || (usage?.total ?? 0) + microcents > caps.monthly)
      throw new ORPCError("BILLING_QUOTA_EXCEEDED", { status: 409 });
    const id = Bun.randomUUIDv7();
    if (action === "grant_credits") {
      const expiresAt = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
      await grantCredits(tx, {
        workspaceId: targetId,
        kind: "timed",
        source: id,
        startsAt: now,
        expiresAt,
        amount: microcents,
      });
    } else {
      try {
        await debitCredits(tx, targetId, microcents, now);
      } catch (error) {
        if (error instanceof InsufficientCredits) throw new ORPCError("CONFLICT");
        throw error;
      }
    }
    await tx.insert(opsAuditLogs).values({
      ...entry,
      id,
      targetKind: "workspace",
      metadata: sql`${JSON.stringify({ microcents })}::text::jsonb`,
    });
    return { workspaceId: targetId };
  });
  if (out.runnerIds) await Promise.all(out.runnerIds.map((runnerId) => gateway.revoke(runnerId)));
  if (out.workspaceId) await realtime.changed(out.workspaceId, out.runId);
  if (out.runnerId) await gateway.wake(out.runnerId);
  return {};
}
