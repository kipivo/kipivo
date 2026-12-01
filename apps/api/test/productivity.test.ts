import { expect, test } from "bun:test";
import { and, eq, sql } from "drizzle-orm";
import {
  artifacts,
  messages,
  notifications,
  routines,
  runs,
  tasks,
  workspaces,
} from "@kipivo/db/schema";
import { createRunPush, registerPushToken } from "../src/push";
import { isQuiet } from "../src/productivity/notifications";
import { dispatchDueRoutines } from "../src/routines/routine-scheduler";
import { quietRoutineMarker, routineReportNotice } from "../src/routines/routine-report";
import { transitionRun } from "../src/runs";
import { harness, login, scenario } from "./harness";

test("workspace search matches Chinese substrings and English words and enforces scope", async () => {
  const app = await harness();
  try {
    const owner = await scenario(app.url);
    const other = await scenario(app.url);
    const bot = await owner.client.bots.create({
      workspaceId: owner.workspace.id,
      name: "Search Bot",
      rolePrompt: "Example",
      defaultExecutor: "mock",
    });
    const unrelated = await other.client.bots.create({
      workspaceId: other.workspace.id,
      name: "Other Bot",
      rolePrompt: "Example",
      defaultExecutor: "mock",
    });
    await app.db.insert(messages).values([
      {
        botId: bot.id,
        kind: "text",
        role: "user",
        content: "正在检查数据库性能异常，应用需要进一步诊断。",
      },
      {
        botId: unrelated.id,
        kind: "text",
        role: "user",
        content: "数据库性能 PRIVATE OTHER WORKSPACE",
      },
    ]);
    const task = await owner.client.tasks.create({
      projectId: owner.project.id,
      title: "Database health check",
      prompt: "Inspect connection pooling limits",
    });
    const [run] = await app.db
      .insert(runs)
      .values({
        taskId: task.id,
        executor: "mock",
        summary: "Found an unhealthy database connection pool",
      })
      .returning();
    const memory = await owner.client.memories.create({
      workspaceId: owner.workspace.id,
      scope: "workspace",
      content: "数据库性能记录",
    });

    const chinese = await owner.client.search.query({
      workspaceId: owner.workspace.id,
      q: "数据库性能",
    });
    expect(chinese.map(({ kind }) => kind).sort()).toEqual(["memory", "message"]);
    expect(chinese.some(({ id }) => id === memory.id)).toBe(true);
    expect(
      chinese.every(
        ({ matches, excerpt, targetPath }) =>
          matches.some(([start, end]) => excerpt.slice(start, end) === "数据库性能") &&
          targetPath.includes(owner.workspace.id),
      ),
    ).toBe(true);
    expect(JSON.stringify(chinese)).not.toContain("PRIVATE");
    const english = await owner.client.search.query({
      workspaceId: owner.workspace.id,
      q: "database pool",
      kinds: ["run"],
    });
    expect(english).toMatchObject([{ id: run!.id, kind: "run" }]);
    expect(english[0]?.targetPath).toContain("/runs/" + run!.id);
    await expect(
      other.client.search.query({ workspaceId: owner.workspace.id, q: "数据库性能" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    const index = await app.db.execute<{
      name: string;
    }>(sql`select indexname as name from pg_indexes
      where indexname in ('messages_content_trgm_idx', 'messages_content_fts_idx')`);
    expect(index).toHaveLength(2);
  } finally {
    await app.close();
  }
});

test("prompt snippets isolate workspaces and enforce unique slugs within each scope", async () => {
  const app = await harness();
  try {
    const owner = await login(app.url);
    const other = await login(app.url);
    const workspaceId = owner.workspace.id;
    const fields = {
      workspaceId,
      slug: "fix-cache",
      title: "Fix cache",
      template: "Check caching",
      scope: "personal",
    } as const;
    const personal = await owner.client.snippets.create(fields);
    const shared = await owner.client.snippets.create({ ...fields, scope: "workspace" });
    await expect(owner.client.snippets.create(fields)).rejects.toMatchObject({ code: "CONFLICT" });
    const third = await owner.client.snippets.create({ ...fields, slug: "check-cache" });
    await expect(
      owner.client.snippets.update({ workspaceId, snippetId: third.id, slug: fields.slug }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(other.client.snippets.list({ workspaceId })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(
      other.client.snippets.remove({ workspaceId, snippetId: shared.id }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await owner.client.snippets.list({ workspaceId })).map(({ id }) => id).sort()).toEqual(
      [personal.id, shared.id, third.id].sort(),
    );
    await owner.client.snippets.remove({ workspaceId, snippetId: personal.id });
    expect(await owner.client.snippets.list({ workspaceId })).toHaveLength(2);
  } finally {
    await app.close();
  }
});

test("quiet hours cross midnight, retain Inbox notices, and keep approvals urgent", async () => {
  const app = await harness();
  try {
    const owner = await scenario(app.url);
    const other = await login(app.url);
    const workspaceId = owner.workspace.id;
    const hours = { start: "22:00", end: "07:00", timezone: "Asia/Shanghai" };
    expect(isQuiet(hours, new Date("2025-01-02T14:00:00Z"))).toBe(true);
    expect(isQuiet(hours, new Date("2025-01-02T21:45:00Z"))).toBe(true);
    expect(isQuiet(hours, new Date("2025-01-02T23:00:00Z"))).toBe(false);
    expect(await owner.client.notifications.saveQuietHours({ hours })).toEqual(hours);
    expect(await owner.client.notifications.quietHours({})).toEqual(hours);
    const [workspace] = await app.db
      .select()
      .from(workspaces)
      .where(eq(workspaces.id, workspaceId));
    await registerPushToken(app.db, workspace!.ownerId, {
      token: "ExponentPushToken[fixture]" as never,
      platform: "android",
      locale: "en",
    });
    const sent: unknown[] = [];
    const publish = createRunPush(app.db, {
      now: () => new Date("2025-01-02T22:00:00Z"),
      fetch: async (_endpoint, init) => {
        sent.push(JSON.parse(String(init.body)));
        return Response.json({ data: [{ status: "ok" }] });
      },
    });
    const identity = { id: Bun.randomUUIDv7(), taskId: owner.task.id } as const;
    await publish({ ...identity, status: "completed" });
    expect(sent).toHaveLength(0);
    await publish({ ...identity, status: "awaiting_review" });
    expect(sent).toHaveLength(1);
    await publish({ ...identity, status: "awaiting_review" });
    expect(sent).toHaveLength(1);

    const page = await owner.client.notifications.list({ workspaceId, limit: 1 });
    expect(page.unread).toBe(2);
    expect(page.nextCursor).toBeTruthy();
    const second = await owner.client.notifications.list({ workspaceId, before: page.nextCursor! });
    expect(second.items).toHaveLength(1);
    await expect(
      other.client.notifications.markRead({ workspaceId, notificationId: page.items[0]!.id }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await owner.client.notifications.markRead({ workspaceId, notificationId: page.items[0]!.id });
    expect((await owner.client.notifications.list({ workspaceId })).unread).toBe(1);
    await owner.client.notifications.markAllRead({ workspaceId });
    expect((await owner.client.notifications.list({ workspaceId })).unread).toBe(0);
  } finally {
    await app.close();
  }
});

test("a completed quiet Routine retains its report and closes the schedule without a notification", async () => {
  const app = await harness();
  try {
    const owner = await scenario(app.url);
    const workspaceId = owner.workspace.id;
    const bot = await owner.client.bots.create({
      workspaceId,
      name: "Quiet bot",
      defaultProjectId: owner.project.id,
      rolePrompt: "Run checks",
      defaultExecutor: "mock",
    });
    const now = new Date("2091-02-02T10:00:00.000Z");
    const routine = await owner.client.routines.create({
      botId: bot.id,
      name: "Quiet check",
      cron: "0 * * * *",
      timezone: "UTC",
      mode: "alongside",
      prompt: "Inspect changes",
      endsAt: now.toISOString(),
      onlyNotifyOnChange: true,
    });
    await app.db.update(routines).set({ nextRunAt: now }).where(eq(routines.id, routine.id));
    const [runId] = await dispatchDueRoutines(app.botServices, now);
    expect(runId).toBeTruthy();
    const [queued] = await app.db.select().from(runs).where(eq(runs.id, runId!));
    const [task] = await app.db.select().from(tasks).where(eq(tasks.id, queued!.taskId));
    expect(task!.prompt).toContain(quietRoutineMarker);

    const notices: unknown[] = [];
    await app.db.transaction(async (tx) => {
      await transitionRun(tx, runId!, "queued", "dispatching");
      await transitionRun(tx, runId!, "dispatching", "running");
      await tx.insert(artifacts).values([
        { runId: runId!, kind: "diff", content: "", truncated: false },
        { runId: runId!, kind: "checks", content: '[{"name":"test","ok":true}]', truncated: false },
      ]);
      const done = await transitionRun(
        tx,
        runId!,
        "running",
        "completed",
        {
          summary: quietRoutineMarker + "\nNo issues found.",
        },
        (item) => {
          notices.push(item);
        },
      );
      expect(await routineReportNotice(tx, done!, workspaceId)).toBeUndefined();
    });
    expect(notices).toHaveLength(0);
    const [report] = await app.db
      .select()
      .from(messages)
      .where(and(eq(messages.runId, runId!), eq(messages.kind, "routine_report")));
    expect(report?.content).toContain("No issues found.");
    expect(report?.content).not.toContain(quietRoutineMarker);
    const [schedule] = await app.db.select().from(routines).where(eq(routines.id, routine.id));
    expect(schedule).toMatchObject({ enabled: false, nextRunAt: null });
    expect(
      await app.db.select().from(notifications).where(eq(notifications.workspaceId, workspaceId)),
    ).toHaveLength(0);
  } finally {
    await app.close();
  }
});
