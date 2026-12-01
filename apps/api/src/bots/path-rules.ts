import { changedFilePath } from "@kipivo/protocol";
import { ORPCError } from "@orpc/server";
import { and, asc, eq } from "drizzle-orm";
import { ownedProject, requireWorkspaceAccess } from "../access";
import type { Tx } from "@kipivo/db/factory";
import { artifacts, projectPathRules, type runs } from "@kipivo/db/schema";
import { audit } from "../observability";
import type { BotServices } from "./bots";
import { lockApprovalPolicy, matchApprovalRule } from "./approval-rules";
import type { ProtectedApi } from "../rpc/implementers";

export const mergeTarget = { kind: "tool", value: "git.merge" } as const;
type Context = { run: typeof runs.$inferSelect; projectId: string; workspaceId: string };

export function legacyDiffPaths(
  diff: Pick<typeof artifacts.$inferSelect, "content" | "truncated">,
) {
  if (diff.truncated || diff.content.includes("\ufffd")) return;
  if (!diff.content.trim()) return [];
  const paths = new Set<string>();
  for (const line of diff.content.split("\n")) {
    if (!line.startsWith("diff --git ")) continue;
    const header = line.slice(11);
    // Git quotes unusual paths. An ambiguous or unrecognized header is reviewed by an owner.
    if (!header.startsWith("a/")) return;
    const pair = header.slice(2).split(" b/");
    if (pair.length !== 2) return;
    for (const path of pair) {
      if (!changedFilePath.safeParse(path).success) return;
      paths.add(path);
    }
  }
  return paths.size ? [...paths] : undefined;
}

export async function mergePathPolicy(tx: Tx, { run, projectId }: Context) {
  const rules = await tx
    .select()
    .from(projectPathRules)
    .where(eq(projectPathRules.projectId, projectId));
  if (!rules.length) return;
  let paths = run.changedFiles ?? undefined;
  if (!paths) {
    const [diff] = await tx
      .select({ content: artifacts.content, truncated: artifacts.truncated })
      .from(artifacts)
      .where(and(eq(artifacts.runId, run.id), eq(artifacts.kind, "diff")));
    paths = diff && legacyDiffPaths(diff);
  }
  if (!paths) return { manual: true, role: "owner" as const };
  const affected = rules.filter((rule) => {
    const glob = new Bun.Glob(rule.globPattern);
    return paths.some((path) => glob.match(path));
  });
  if (!affected.length) return;
  const role = affected.some(({ minApproverRole }) => minApproverRole === "owner")
    ? "owner"
    : "maintainer";
  return {
    role,
    manual: role === "owner" || affected.some(({ requireManualAsk }) => requireManualAsk),
  } as const;
}

export async function requireMergeApproval(tx: Tx, context: Context, userId: string) {
  await lockApprovalPolicy(tx, context.workspaceId);
  if ((await matchApprovalRule(tx, context.workspaceId, mergeTarget)) === "block")
    throw new ORPCError("FORBIDDEN");
  const path = await mergePathPolicy(tx, context);
  await requireWorkspaceAccess(tx, userId, context.workspaceId, path?.role ?? "maintainer", true);
}

export function pathRuleRoutes(api: ProtectedApi, { db, realtime }: BotServices) {
  const dto = (row: typeof projectPathRules.$inferSelect) => ({
    ...row,
    createdAt: row.createdAt.toISOString(),
  });
  return {
    listPathRules: api.projects.listPathRules.handler(async ({ context, input }) => {
      await ownedProject(db, context.userId, input.projectId);
      return (
        await db
          .select()
          .from(projectPathRules)
          .where(eq(projectPathRules.projectId, input.projectId))
          .orderBy(asc(projectPathRules.globPattern))
      ).map(dto);
    }),
    savePathRule: api.projects.savePathRule.handler(async ({ context, input }) => {
      if (
        input.globPattern.startsWith("!") ||
        input.globPattern.startsWith("/") ||
        input.globPattern.includes("\\") ||
        input.globPattern.includes("\0") ||
        input.globPattern.split("/").includes("..")
      )
        throw new ORPCError("BAD_REQUEST");
      const result = await db.transaction(async (tx) => {
        const project = await ownedProject(tx, context.userId, input.projectId, "owner");
        await lockApprovalPolicy(tx, project.workspaceId);
        await requireWorkspaceAccess(tx, context.userId, project.workspaceId, "owner", true);
        const [row] = await tx
          .insert(projectPathRules)
          .values(input)
          .onConflictDoUpdate({
            target: [projectPathRules.projectId, projectPathRules.globPattern],
            set: {
              minApproverRole: input.minApproverRole,
              requireManualAsk: input.requireManualAsk,
            },
          })
          .returning();
        return { workspaceId: project.workspaceId, rule: dto(row!) };
      });
      audit("project_path_rule_saved", {
        user_id: context.userId,
        workspace_id: result.workspaceId,
        project_id: input.projectId,
      });
      await realtime.changed(result.workspaceId);
      return result.rule;
    }),
    removePathRule: api.projects.removePathRule.handler(async ({ context, input }) => {
      const workspaceId = await db.transaction(async (tx) => {
        const project = await ownedProject(tx, context.userId, input.projectId, "owner");
        await lockApprovalPolicy(tx, project.workspaceId);
        await requireWorkspaceAccess(tx, context.userId, project.workspaceId, "owner", true);
        const [row] = await tx
          .delete(projectPathRules)
          .where(
            and(eq(projectPathRules.id, input.ruleId), eq(projectPathRules.projectId, project.id)),
          )
          .returning({ id: projectPathRules.id });
        if (!row) throw new ORPCError("NOT_FOUND");
        return project.workspaceId;
      });
      audit("project_path_rule_removed", {
        user_id: context.userId,
        workspace_id: workspaceId,
        project_id: input.projectId,
      });
      await realtime.changed(workspaceId);
      return {};
    }),
  };
}
