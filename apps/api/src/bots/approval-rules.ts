import type { RpcInput } from "@kipivo/protocol";
import { ORPCError } from "@orpc/server";
import { and, asc, eq } from "drizzle-orm";
import { requireWorkspaceAccess } from "../access";
import type { BotServices } from "./bots";
import type { Db, Tx } from "@kipivo/db/factory";
import { approvalRules, workspaces } from "@kipivo/db/schema";

type RuleInput = RpcInput["approvalRules"]["upsert"];
export type ApprovalTarget = RuleInput["target"];

function ruleDto({
  id,
  workspaceId,
  targetKind,
  targetValue,
  effect,
}: typeof approvalRules.$inferSelect) {
  return { id, workspaceId, target: { kind: targetKind, value: targetValue }, effect };
}

function targetKey(value: string) {
  // Exact targets may exceed PostgreSQL's maximum B-tree index row size.
  return Bun.CryptoHasher.hash("sha256", value, "hex");
}

export function normalizeTarget(target: ApprovalTarget): ApprovalTarget {
  if (target.kind !== "domain") return target;
  return { kind: "domain", value: target.value.toLowerCase().replace(/\.$/, "") || target.value };
}

/** Serialize decisions and policy changes for the same workspace without blocking FK inserts. */
export async function lockApprovalPolicy(tx: Tx, workspaceId: string) {
  await tx
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .for("no key update");
}

export async function matchApprovalRule(tx: Tx, workspaceId: string, target: ApprovalTarget) {
  const value = normalizeTarget(target).value;
  const rules = await tx
    .select({ effect: approvalRules.effect })
    .from(approvalRules)
    .where(
      and(
        eq(approvalRules.workspaceId, workspaceId),
        eq(approvalRules.targetKind, target.kind),
        eq(approvalRules.targetKey, targetKey(value)),
        eq(approvalRules.targetValue, value),
      ),
    );
  if (rules.some(({ effect }) => effect === "block")) return "block";
  if (rules.some(({ effect }) => effect === "allow")) return "allow";
}

export async function putApprovalRule(tx: Tx, input: RuleInput) {
  const { kind: targetKind, value: targetValue } = normalizeTarget(input.target);
  const fields = {
    workspaceId: input.workspaceId,
    targetKind,
    targetValue,
    targetKey: targetKey(targetValue),
    effect: input.effect,
  };
  const [row] = await tx
    .insert(approvalRules)
    .values(fields)
    .onConflictDoUpdate({
      target: [
        approvalRules.workspaceId,
        approvalRules.targetKind,
        approvalRules.targetKey,
        approvalRules.effect,
      ],
      set: { targetValue },
    })
    .returning();
  if (!row) throw new Error("Approval rule mutation did not return a row");
  return ruleDto(row);
}

export async function listApprovalRules(db: Db, userId: string, workspaceId: string) {
  await requireWorkspaceAccess(db, userId, workspaceId);
  const rules = await db
    .select()
    .from(approvalRules)
    .where(eq(approvalRules.workspaceId, workspaceId))
    .orderBy(
      asc(approvalRules.targetKind),
      asc(approvalRules.targetValue),
      asc(approvalRules.effect),
    );
  return rules.map(ruleDto);
}

export async function upsertApprovalRule(
  { db, realtime }: BotServices,
  userId: string,
  input: RuleInput,
) {
  const rule = await db.transaction(async (tx) => {
    await requireWorkspaceAccess(tx, userId, input.workspaceId, "maintainer", true);
    await lockApprovalPolicy(tx, input.workspaceId);
    return putApprovalRule(tx, input);
  });
  await realtime.changed(rule.workspaceId);
  return rule;
}

export async function removeApprovalRule(
  { db, realtime }: BotServices,
  userId: string,
  ruleId: string,
) {
  const workspaceId = await db.transaction(async (tx) => {
    const [row] = await tx
      .select({ workspaceId: approvalRules.workspaceId })
      .from(approvalRules)
      .where(eq(approvalRules.id, ruleId));
    if (!row) throw new ORPCError("NOT_FOUND");
    await requireWorkspaceAccess(tx, userId, row.workspaceId, "maintainer", true);
    await lockApprovalPolicy(tx, row.workspaceId);
    await tx.delete(approvalRules).where(eq(approvalRules.id, ruleId));
    return row.workspaceId;
  });
  await realtime.changed(workspaceId);
}
