import { ORPCError } from "@orpc/server";
import { and, eq } from "drizzle-orm";
import { logScope } from "./observability";
import type { Db, Tx } from "./db";
import { projects, runners, runs, tasks, workspaces } from "./db/schema";

export async function personalWorkspace(db: Db | Tx, userId: string) {
  await db
    .insert(workspaces)
    .values({ ownerId: userId, name: "Personal" })
    .onConflictDoNothing({ target: workspaces.ownerId });
  const [workspace] = await db.select().from(workspaces).where(eq(workspaces.ownerId, userId));
  if (!workspace) throw new Error("Personal workspace was not created");
  return workspace;
}

export async function ownedWorkspace(db: Db | Tx, userId: string, workspaceId: string) {
  const [workspace] = await db
    .select()
    .from(workspaces)
    .where(and(eq(workspaces.id, workspaceId), eq(workspaces.ownerId, userId)));
  if (!workspace) throw new ORPCError("NOT_FOUND");
  logScope(workspace.id);
  return workspace;
}

export async function ownedProject(db: Db, userId: string, projectId: string) {
  const [row] = await db
    .select({ project: projects })
    .from(projects)
    .innerJoin(workspaces, eq(workspaces.id, projects.workspaceId))
    .where(and(eq(projects.id, projectId), eq(workspaces.ownerId, userId)));
  if (!row) throw new ORPCError("NOT_FOUND");
  logScope(row.project.workspaceId);
  return row.project;
}

export async function ownedTask(db: Db | Tx, userId: string, taskId: string) {
  const [row] = await db
    .select({ task: tasks, workspaceId: workspaces.id })
    .from(tasks)
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .innerJoin(workspaces, eq(workspaces.id, projects.workspaceId))
    .where(and(eq(tasks.id, taskId), eq(workspaces.ownerId, userId)));
  if (!row) throw new ORPCError("NOT_FOUND");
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

export async function ownedRun(db: Db | Tx, userId: string, runId: string, lock = false) {
  const query = runQuery(db)
    .innerJoin(workspaces, eq(workspaces.id, projects.workspaceId))
    .where(and(eq(runs.id, runId), eq(workspaces.ownerId, userId)));
  const [row] = lock ? await query.for("update", { of: runs }) : await query;
  if (!row) throw new ORPCError("NOT_FOUND");
  logScope(row.project.workspaceId, row.run.id);
  return row;
}

export async function assignedRun(tx: Tx, runnerId: string, runId: string) {
  const [row] = await runQuery(tx)
    .where(and(eq(runs.id, runId), eq(runs.runnerId, runnerId)))
    .for("update", { of: runs });
  return row;
}

export async function ownedRunner(db: Db | Tx, userId: string, runnerId: string) {
  const [row] = await db
    .select({ runner: runners })
    .from(runners)
    .innerJoin(workspaces, eq(workspaces.id, runners.workspaceId))
    .where(and(eq(runners.id, runnerId), eq(workspaces.ownerId, userId)));
  if (!row) throw new ORPCError("NOT_FOUND");
  logScope(row.runner.workspaceId);
  return row.runner;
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
