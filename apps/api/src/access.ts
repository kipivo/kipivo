import type { workspaceRole } from "@kipivo/protocol";
import { ORPCError } from "@orpc/server";
import { and, asc, desc, eq, inArray, isNull, sql, type SQLWrapper } from "drizzle-orm";
import type { z } from "zod";
import { logScope } from "./observability";
import type { Db, Tx } from "@kipivo/db/factory";
import {
  bots,
  projects,
  runners,
  runs,
  tasks,
  workspaceMembers,
  workspaces,
} from "@kipivo/db/schema";

export type WorkspaceRole = z.infer<typeof workspaceRole>;
const roles: readonly WorkspaceRole[] = ["member", "maintainer", "owner"];

export function permitsRole(actual: WorkspaceRole, minimum: WorkspaceRole) {
  return roles.indexOf(actual) >= roles.indexOf(minimum);
}

export function workspaceIdsWithAccess(
  db: Db | Tx,
  userId: string,
  minimum: WorkspaceRole = "member",
) {
  return db
    .select({ id: workspaceMembers.workspaceId })
    .from(workspaceMembers)
    .where(
      and(
        eq(workspaceMembers.userId, userId),
        inArray(workspaceMembers.role, roles.slice(roles.indexOf(minimum))),
      ),
    );
}

export function workspaceMembership(
  userId: string | SQLWrapper,
  workspaceId: SQLWrapper,
  minimum: WorkspaceRole = "member",
) {
  return and(
    eq(workspaceMembers.workspaceId, workspaceId),
    eq(workspaceMembers.userId, userId),
    minimum === "member"
      ? undefined
      : inArray(workspaceMembers.role, roles.slice(roles.indexOf(minimum))),
  );
}

function requireRole<T extends { role: WorkspaceRole }>(
  row: T | undefined,
  minimum: WorkspaceRole,
): asserts row is T {
  if (!row) throw new ORPCError("NOT_FOUND");
  if (!permitsRole(row.role, minimum)) throw new ORPCError("FORBIDDEN");
}

export async function personalWorkspace(db: Db | Tx, userId: string) {
  return db.transaction(async (tx) => {
    await tx
      .insert(workspaces)
      .values({ ownerId: userId, name: "Personal", isPersonal: true })
      .onConflictDoNothing({
        target: workspaces.ownerId,
        where: sql`${workspaces.isPersonal} = true`,
      });
    const [workspace] = await tx
      .select()
      .from(workspaces)
      .where(and(eq(workspaces.ownerId, userId), workspaces.isPersonal));
    if (!workspace) throw new Error("Personal workspace was not created");
    await tx
      .insert(workspaceMembers)
      .values({
        workspaceId: workspace.id,
        userId,
        role: "owner",
      })
      .onConflictDoNothing();
    return workspace;
  });
}

export async function joinedWorkspaces(db: Db, userId: string) {
  return db
    .select({
      id: workspaces.id,
      name: workspaces.name,
      isPersonal: workspaces.isPersonal,
      primaryOwnerId: workspaces.ownerId,
      role: workspaceMembers.role,
      isPrimaryOwner: sql<boolean>`${workspaces.ownerId} = ${userId}`,
    })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
    .where(eq(workspaceMembers.userId, userId))
    .orderBy(desc(workspaces.isPersonal), asc(workspaces.name), asc(workspaces.id));
}

export async function requireWorkspaceAccess(
  db: Db | Tx,
  userId: string,
  workspaceId: string,
  minimum: WorkspaceRole = "member",
  lock = false,
) {
  const query = db
    .select({ workspace: workspaces, role: workspaceMembers.role })
    .from(workspaces)
    .innerJoin(workspaceMembers, workspaceMembership(userId, workspaces.id))
    .where(eq(workspaces.id, workspaceId));
  const [row] = lock ? await query.for("share", { of: workspaceMembers }) : await query;
  requireRole(row, minimum);
  logScope(workspaceId);
  return { ...row.workspace, role: row.role };
}

export async function ownedProject(
  db: Db | Tx,
  userId: string,
  projectId: string,
  minimum: WorkspaceRole = "member",
) {
  const [row] = await db
    .select({ project: projects, role: workspaceMembers.role })
    .from(projects)
    .innerJoin(workspaceMembers, workspaceMembership(userId, projects.workspaceId))
    .where(eq(projects.id, projectId));
  requireRole(row, minimum);
  logScope(row.project.workspaceId);
  return row.project;
}

export async function ownedTask(
  db: Db | Tx,
  userId: string,
  taskId: string,
  minimum: WorkspaceRole = "member",
) {
  const [row] = await db
    .select({ task: tasks, workspaceId: projects.workspaceId, role: workspaceMembers.role })
    .from(tasks)
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .innerJoin(workspaceMembers, workspaceMembership(userId, projects.workspaceId))
    .where(eq(tasks.id, taskId));
  requireRole(row, minimum);
  logScope(row.workspaceId);
  return row;
}

function runQuery(db: Db | Tx) {
  return db
    .select({ run: runs, task: tasks, project: projects })
    .from(runs)
    .innerJoin(tasks, eq(tasks.id, runs.taskId))
    .innerJoin(projects, eq(projects.id, tasks.projectId));
}

export async function ownedRun(
  db: Db | Tx,
  userId: string,
  runId: string,
  lock = false,
  minimum: WorkspaceRole = "member",
) {
  const query = runQuery(db)
    .innerJoin(workspaceMembers, workspaceMembership(userId, projects.workspaceId))
    .where(eq(runs.id, runId));
  const [row] = lock ? await query.for("update", { of: runs }) : await query;
  if (!row) throw new ORPCError("NOT_FOUND");
  await requireWorkspaceAccess(db, userId, row.project.workspaceId, minimum, lock);
  logScope(row.project.workspaceId, row.run.id);
  return row;
}

export async function assignedRun(tx: Tx, runnerId: string, runId: string) {
  const [row] = await runQuery(tx)
    .where(and(eq(runs.id, runId), eq(runs.runnerId, runnerId)))
    .for("update", { of: runs });
  return row;
}

export async function ownedRunner(
  db: Db | Tx,
  userId: string,
  runnerId: string,
  minimum: WorkspaceRole = "member",
) {
  const [row] = await db
    .select({ runner: runners, role: workspaceMembers.role })
    .from(runners)
    .innerJoin(workspaceMembers, workspaceMembership(userId, runners.workspaceId))
    .where(eq(runners.id, runnerId));
  requireRole(row, minimum);
  logScope(row.runner.workspaceId);
  return row.runner;
}

export async function ownedBot(
  db: Db | Tx,
  userId: string,
  botId: string,
  lock = false,
  minimum: WorkspaceRole = "member",
) {
  const query = db
    .select({ bot: bots, role: workspaceMembers.role })
    .from(bots)
    .innerJoin(workspaceMembers, workspaceMembership(userId, bots.workspaceId))
    .where(and(eq(bots.id, botId), isNull(bots.deletedAt)));
  const [row] = lock ? await query.for("no key update", { of: bots }) : await query;
  requireRole(row, minimum);
  if (lock) await requireWorkspaceAccess(db, userId, row.bot.workspaceId, minimum, true);
  return row.bot;
}

export async function runInWorkspace(
  tx: Tx,
  workspaceId: string,
  runId: string,
  skipLocked = false,
) {
  const [row] = await runQuery(tx)
    .where(and(eq(runs.id, runId), eq(projects.workspaceId, workspaceId)))
    .for("update", skipLocked ? { of: runs, skipLocked: true } : { of: runs });
  return row;
}

export async function lockWorkspace(
  tx: Tx,
  userId: string,
  workspaceId: string,
  minimum: WorkspaceRole = "member",
) {
  await requireWorkspaceAccess(tx, userId, workspaceId, minimum);
  const [locked] = await tx
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId))
    .for("no key update");
  if (!locked) throw new ORPCError("NOT_FOUND");
  return requireWorkspaceAccess(tx, userId, workspaceId, minimum);
}

export async function requireOwnershipTransfer(tx: Tx, userId: string, workspaceIds: string[]) {
  const [otherMember] = await tx
    .select({ id: workspaceMembers.userId })
    .from(workspaceMembers)
    .where(
      and(
        inArray(workspaceMembers.workspaceId, workspaceIds),
        sql`${workspaceMembers.userId} <> ${userId}`,
      ),
    )
    .limit(1);
  if (otherMember)
    throw new ORPCError("CONFLICT", { data: { code: "workspace_ownership_transfer_required" } });
}
