import type { Db, Tx } from "@kipivo/db/factory";
import { approvals, type runs } from "@kipivo/db/schema";
import type { RpcInput } from "@kipivo/protocol";
import { ORPCError } from "@orpc/server";
import { and, desc, eq, lt } from "drizzle-orm";
import { ownedBot, ownedRun, requireWorkspaceAccess } from "../access";

export type Approval = typeof approvals.$inferSelect;
export type Run = typeof runs.$inferSelect;

export function approvalDto({
  requestId: _requestId,
  terminalConcurrent: _terminalConcurrent,
  terminalClaimedAt: _terminalClaimedAt,
  expiresAt,
  decidedAt,
  ...row
}: Approval) {
  return {
    ...row,
    expiresAt: expiresAt?.toISOString() ?? null,
    decidedAt: decidedAt?.toISOString() ?? null,
  };
}

export async function ownedApproval(db: Db | Tx, userId: string, id: string) {
  const [approval] = await db.select().from(approvals).where(eq(approvals.id, id));
  if (!approval) throw new ORPCError("NOT_FOUND");
  await requireWorkspaceAccess(db, userId, approval.workspaceId);
  return approval;
}

export async function getApproval(db: Db, userId: string, id: string) {
  return approvalDto(await ownedApproval(db, userId, id));
}

export async function listApprovals(db: Db, userId: string, botId: string) {
  await ownedBot(db, userId, botId);
  const rows = await db
    .select()
    .from(approvals)
    .where(eq(approvals.botId, botId))
    .orderBy(desc(approvals.id));
  return rows.map(approvalDto);
}

export async function listWorkspaceApprovals(
  db: Db,
  userId: string,
  { workspaceId, pending, before }: RpcInput["approvals"]["listWorkspace"],
) {
  await requireWorkspaceAccess(db, userId, workspaceId);
  const rows = await db
    .select()
    .from(approvals)
    .where(
      and(
        eq(approvals.workspaceId, workspaceId),
        pending ? eq(approvals.status, "pending") : undefined,
        before ? lt(approvals.id, before) : undefined,
      ),
    )
    .orderBy(desc(approvals.id))
    .limit(100);
  return rows.map(approvalDto);
}

export async function listRunApprovals(db: Db, userId: string, runId: string) {
  await ownedRun(db, userId, runId);
  const rows = await db
    .select()
    .from(approvals)
    .where(eq(approvals.runId, runId))
    .orderBy(desc(approvals.id));
  return rows.map(approvalDto);
}

export function requiresAnswer({ kind }: Pick<Approval, "kind">) {
  return kind === "agent_question" || kind === "plan_review";
}
