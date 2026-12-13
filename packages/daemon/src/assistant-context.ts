import { redactSecrets } from "@kipivo/core";
import type { Bot } from "@kipivo/protocol/domain";
import type { SqliteStorage } from "@kipivo/storage";

export function goals(db: SqliteStorage, bot: Bot) {
  const jobs = new Map(db.botJobs.list(bot.workspaceId, bot.id).map((j) => [j.id, j]));
  return db.listGoals(bot.workspaceId).map((g) => {
    const job = jobs.get(g.goalId);
    const tasks = db.listGoalTasks(g.goalId);
    const done = job
      ? job.steps.filter((s) => ["accepted", "succeeded"].includes(s.status)).length
      : tasks.filter((t) => t.state === "done").length;
    return {
      id: g.goalId,
      title: redactSecrets(g.title),
      state: job?.status ?? g.state,
      threadId: db.assistant.get(bot, "goal", g.goalId)?.threadId,
      tasks: job
        ? []
        : tasks
            .filter((t) => t.state !== "cancelled")
            .map((t) => ({
              id: t.taskId,
              title: redactSecrets(t.title),
              done: t.state === "done",
              revision: t.revision,
              dueAt: t.dueAt,
            })),
      doneWhen: g.doneWhen.map((line) => redactSecrets(line)),
      progress: db.listGoalProgress(g.goalId, 4).map((p) => redactSecrets(p.summary).slice(0, 200)),
      done,
      open: job
        ? job.steps.length - done
        : tasks.filter((t) => !["done", "cancelled"].includes(t.state)).length,
      updatedAt: job?.updatedAt ?? g.updatedAt,
      job: !!job,
    };
  });
}
export function goalContext(db: SqliteStorage, bot: Bot, threadId?: string, turnId?: string) {
  if (!threadId) return;
  // Only the owning Bot can see the job. Delegates receive the explicit step prompt alone.
  const job = db.botJobs
    .list(bot.workspaceId, bot.id)
    .find((job) =>
      job.steps.some(
        (s) =>
          s.botId === bot.id &&
          s.workspaceId === bot.workspaceId &&
          ((s.turnId === turnId && turnId) || s.threadId === threadId),
      ),
    );
  const goal = db
    .listGoals(bot.workspaceId)
    .find(
      (g) => g.goalId === job?.id || db.assistant.get(bot, "goal", g.goalId)?.threadId === threadId,
    );
  if (!goal) return;
  const steps = db.botJobs
    .get(goal.goalId)
    ?.steps.map((s) => ({ id: s.id, status: s.status, dependsOn: s.dependsOn }));
  const tasks = db
    .listGoalTasks(goal.goalId)
    .filter((t) => !["done", "cancelled"].includes(t.state))
    .slice(0, 12)
    .map((t) => ({ title: t.title.slice(0, 140), state: t.state, dueAt: t.dueAt }));
  return redactSecrets(
    JSON.stringify({
      title: goal.title,
      state: goal.state,
      rules: goal.rules,
      doneWhen: goal.doneWhen,
      steps,
      tasks,
      progress: db.listGoalProgress(goal.goalId, 5).map((p) => p.summary.slice(0, 200)),
    }),
  ).slice(0, 4000);
}
