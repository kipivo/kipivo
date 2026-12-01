import { takeoverReason } from "@kipivo/protocol";
import type { z } from "zod";
import { ORPCError } from "@orpc/server";
import { requireWorkspaceAccess } from "../access";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { addBotMessage } from "../bots/bots";
import type { Tx } from "@kipivo/db/factory";
import {
  approvals,
  bots,
  projects,
  runners,
  runs,
  sandboxComputers,
  tasks,
  workspaces,
} from "@kipivo/db/schema";
import type { PushApproval } from "../push";

export type TakeoverReason = z.infer<typeof takeoverReason>;
export type TakeoverRecord = { approvalId: string; computerId: string };
type Approval = typeof approvals.$inferSelect;

function runningComputer() {
  return and(
    eq(runs.status, "running"),
    eq(sandboxComputers.state, "running"),
    eq(runs.runnerId, sandboxComputers.runnerId),
    eq(sandboxComputers.workspaceId, bots.workspaceId),
    eq(projects.workspaceId, bots.workspaceId),
    eq(runners.workspaceId, bots.workspaceId),
    eq(runners.kind, "sandbox"),
    isNull(bots.deletedAt),
    or(
      and(eq(sandboxComputers.scope, "team"), isNull(sandboxComputers.botId)),
      and(eq(sandboxComputers.scope, "private"), eq(sandboxComputers.botId, bots.id)),
    ),
  );
}

export async function openRunTakeover(
  tx: Tx,
  runner: { id: string; workspaceId: string },
  reason: TakeoverReason,
) {
  const active = await tx
    .select({
      workspaceId: bots.workspaceId,
      botId: bots.id,
      runId: runs.id,
      projectId: projects.id,
      computerId: sandboxComputers.id,
    })
    .from(runs)
    .innerJoin(tasks, eq(tasks.id, runs.taskId))
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .innerJoin(bots, eq(bots.id, runs.botId))
    .innerJoin(runners, eq(runners.id, runs.runnerId))
    .innerJoin(sandboxComputers, eq(sandboxComputers.id, runs.sandboxComputerId))
    .where(
      and(runningComputer(), eq(runners.id, runner.id), eq(bots.workspaceId, runner.workspaceId)),
    )
    .orderBy(runs.id)
    .limit(2)
    .for("no key update", { of: runs });
  const [run] = active;
  if (active.length !== 1 || !run) throw new ORPCError("CONFLICT");

  const [existing] = await tx
    .select({ id: approvals.id })
    .from(approvals)
    .where(and(pendingRunTakeover(run.runId), eq(approvals.workspaceId, run.workspaceId)))
    .limit(1);
  if (existing) return { approvalId: existing.id };

  const payload = {
    target: { kind: "tool", value: "browser.human_takeover" },
    takeoverReason: reason,
    computerId: run.computerId,
  } satisfies Approval["payload"];
  const [approval] = await tx
    .insert(approvals)
    .values({
      kind: "human_takeover",
      status: "pending",
      workspaceId: run.workspaceId,
      botId: run.botId,
      runId: run.runId,
      payload: sql`${JSON.stringify(payload)}::text::jsonb`,
    })
    .returning({ id: approvals.id });
  if (!approval) throw new Error("Takeover approval creation did not return an ID");
  await addBotMessage(tx, {
    botId: run.botId,
    runId: run.runId,
    projectId: run.projectId,
    approvalId: approval.id,
    role: "system",
    kind: "approval_card",
    content: "",
  });
  const notice: PushApproval = {
    approvalId: approval.id,
    workspaceId: run.workspaceId,
    botId: run.botId,
  };
  return { approvalId: approval.id, notice, runId: run.runId };
}

export async function ownedRunTakeover(tx: Tx, userId: string, approvalId: string) {
  const [entry] = await tx
    .select({ runId: approvals.runId, workspaceId: approvals.workspaceId })
    .from(approvals)
    .where(and(eq(approvals.id, approvalId), eq(approvals.kind, "human_takeover")));
  if (!entry) throw new ORPCError("NOT_FOUND");
  await requireWorkspaceAccess(tx, userId, entry.workspaceId, "maintainer");
  if (!entry.runId) throw new ORPCError("CONFLICT");

  // Match the Run transition lock order. The broker call completes before a concurrent
  // transition can expire the approval and revoke this exact takeover.
  const [run] = await tx
    .select({
      workspaceId: bots.workspaceId,
      botId: bots.id,
      runId: runs.id,
      computerId: sandboxComputers.id,
    })
    .from(runs)
    .innerJoin(tasks, eq(tasks.id, runs.taskId))
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .innerJoin(bots, eq(bots.id, runs.botId))
    .innerJoin(workspaces, eq(workspaces.id, bots.workspaceId))
    .innerJoin(runners, eq(runners.id, runs.runnerId))
    .innerJoin(sandboxComputers, eq(sandboxComputers.id, runs.sandboxComputerId))
    .where(
      and(runningComputer(), eq(runs.id, entry.runId), eq(bots.workspaceId, entry.workspaceId)),
    )
    .for("no key update", { of: runs });
  if (!run) throw new ORPCError("CONFLICT");
  await requireWorkspaceAccess(tx, userId, entry.workspaceId, "maintainer", true);

  const [approval] = await tx.select().from(approvals).where(eq(approvals.id, approvalId));
  if (
    !approval ||
    approval.kind !== "human_takeover" ||
    approval.status !== "pending" ||
    approval.runId !== run.runId ||
    approval.workspaceId !== run.workspaceId ||
    approval.botId !== run.botId ||
    approval.payload.computerId !== run.computerId ||
    (approval.expiresAt && approval.expiresAt <= new Date())
  )
    throw new ORPCError("CONFLICT");
  return run;
}

function pendingRunTakeover(runId: string) {
  return and(
    eq(approvals.runId, runId),
    eq(approvals.kind, "human_takeover"),
    eq(approvals.status, "pending"),
  );
}

export async function resolveRunTakeover(tx: Tx, approvalId: string, userId: string) {
  const [updated] = await tx
    .update(approvals)
    .set({ status: "approved", decidedBy: userId, decidedAt: new Date() })
    .where(
      and(
        eq(approvals.id, approvalId),
        eq(approvals.kind, "human_takeover"),
        eq(approvals.status, "pending"),
      ),
    )
    .returning({ id: approvals.id });
  if (!updated) throw new ORPCError("CONFLICT");
}

/** Run transitions already hold the Run row lock. Revoke returned approvals after commit. */
export async function closeRunTakeovers(tx: Tx, runId: string): Promise<TakeoverRecord[]> {
  const expired = await tx
    .update(approvals)
    .set({ status: "expired", decidedAt: new Date() })
    .where(pendingRunTakeover(runId))
    .returning({ approvalId: approvals.id, payload: approvals.payload });
  return expired.flatMap(({ approvalId, payload: { computerId } }) =>
    computerId ? [{ approvalId, computerId }] : [],
  );
}
