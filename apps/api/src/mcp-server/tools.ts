import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { and, desc, eq } from "drizzle-orm";
import { executorName, id, label, prompt } from "@kipivo/protocol";
import { z } from "zod";
import { requireWorkspaceAccess } from "../access";
import type { BotServices } from "../bots/bots";
import { artifacts, projects, runs, tasks } from "@kipivo/db/schema";
import { insertRun } from "../runs";

export const toolScope = new Map([
  ["list_projects", "read:runs"],
  ["list_runs", "read:runs"],
  ["get_run_diff", "read:runs"],
  ["dispatch_task", "write:dispatch"],
] as const);

type Identity = { userId: string; workspaceId: string; scopes: string[] };
const limit = z.number().int().min(1).max(50).default(20);
const workspace = z.object({ workspaceId: id.optional() });
const format = (value: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(value) }],
});
function bounded(text: string | null, limit: number) {
  const value = text ?? "";
  return { content: value.slice(0, limit), truncated: value.length > limit };
}

export function mcpTools({ db, gateway, realtime }: BotServices, identity: Identity) {
  const server = new McpServer({ name: "Kipivo", version: "1.0.0" });
  const { userId, workspaceId } = identity;
  const inWorkspace = eq(projects.workspaceId, workspaceId);
  const requireScope = async (scope: "read:runs" | "write:dispatch") => {
    if (!identity.scopes.includes(scope)) throw new Error("Insufficient scope");
    await requireWorkspaceAccess(db, userId, workspaceId);
  };

  server.registerTool(
    "list_projects",
    {
      description: "List projects in the workspace you authorized.",
      inputSchema: workspace.extend({ limit }).strict(),
    },
    async (input) => {
      await requireScope("read:runs");
      return format(
        await db
          .select({ id: projects.id, name: projects.name, defaultBranch: projects.defaultBranch })
          .from(projects)
          .where(inWorkspace)
          .orderBy(desc(projects.id))
          .limit(input.limit),
      );
    },
  );
  server.registerTool(
    "list_runs",
    {
      description: "List the most recent runs in the workspace you authorized.",
      inputSchema: workspace.extend({ limit, projectId: id.optional() }).strict(),
    },
    async (input) => {
      await requireScope("read:runs");
      return format(
        await db
          .select({
            id: runs.id,
            status: runs.status,
            executor: runs.executor,
            title: tasks.title,
            projectId: projects.id,
            createdAt: runs.createdAt,
          })
          .from(runs)
          .innerJoin(tasks, eq(tasks.id, runs.taskId))
          .innerJoin(projects, eq(projects.id, tasks.projectId))
          .where(and(inWorkspace, input.projectId ? eq(projects.id, input.projectId) : undefined))
          .orderBy(desc(runs.id))
          .limit(input.limit),
      );
    },
  );
  server.registerTool(
    "get_run_diff",
    {
      description:
        "Read a bounded run summary, check results, and diff. A truncated diff requires full review in Kipivo.",
      inputSchema: workspace.extend({ runId: id }).strict(),
    },
    async (input) => {
      await requireScope("read:runs");
      const [run] = await db
        .select({ id: runs.id, status: runs.status, summary: runs.summary })
        .from(runs)
        .innerJoin(tasks, eq(tasks.id, runs.taskId))
        .innerJoin(projects, eq(projects.id, tasks.projectId))
        .where(and(inWorkspace, eq(runs.id, input.runId)));
      if (!run) return { ...format({ error: "Run not found" }), isError: true };
      const rows = await db
        .select({
          kind: artifacts.kind,
          content: artifacts.content,
          truncated: artifacts.truncated,
        })
        .from(artifacts)
        .where(and(eq(artifacts.runId, run.id), eq(artifacts.kind, "diff")));
      const [checks] = await db
        .select({ content: artifacts.content, truncated: artifacts.truncated })
        .from(artifacts)
        .where(and(eq(artifacts.runId, run.id), eq(artifacts.kind, "checks")));
      const diff = rows[0];
      const response = (
        value: { content: string; truncated: boolean } | undefined,
        max: number,
      ) => {
        if (!value) return null;
        const part = bounded(value.content, max);
        return { ...part, truncated: part.truncated || value.truncated };
      };
      return format({
        id: run.id,
        status: run.status,
        summary: bounded(run.summary, 2_000),
        checks: response(checks, 12_000),
        diff: response(diff, 48_000),
      });
    },
  );
  server.registerTool(
    "dispatch_task",
    {
      description:
        "Queue a task in an authorized project for a Kipivo runner. Decisions remain in Kipivo.",
      inputSchema: workspace
        .extend({ projectId: id, title: label, prompt, executor: executorName })
        .strict(),
    },
    async (input) => {
      await requireScope("write:dispatch");
      const result = await db.transaction(async (tx) => {
        await requireWorkspaceAccess(tx, userId, workspaceId);
        const [project] = await tx
          .select({ id: projects.id })
          .from(projects)
          .where(and(inWorkspace, eq(projects.id, input.projectId)));
        if (!project) return;
        const [task] = await tx
          .insert(tasks)
          .values({
            projectId: project.id,
            title: input.title,
            prompt: input.prompt,
          })
          .returning({ id: tasks.id });
        const run = await insertRun(tx, {
          taskId: task!.id,
          executor: input.executor,
          dispatchSource: "external",
        });
        return { taskId: task!.id, run };
      });
      if (!result) return { ...format({ error: "Project not found" }), isError: true };
      await realtime.changed(workspaceId, result.run.id);
      await gateway.wakeRun(input.projectId, result.run);
      return format({ taskId: result.taskId, runId: result.run.id, status: result.run.status });
    },
  );
  return server;
}
