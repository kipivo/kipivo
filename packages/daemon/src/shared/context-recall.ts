import { redactSecrets } from "@kipivo/core";
import type { Bot, Insight } from "@kipivo/protocol/domain";
import type { ContextStorageSlice } from "@kipivo/storage";

type RecallStorage = Pick<ContextStorageSlice, "assistant" | "bots" | "botLibrary">;
const normalize = (s: string) => s.normalize("NFKC").trim().toLowerCase();

export function knowledge(db: Pick<RecallStorage, "assistant">, b: Bot, now: number) {
  const entries = db.assistant.list(b, "insight", 1000);
  for (const entry of entries) {
    if (entry.expiresAt && Date.parse(entry.expiresAt) <= now && entry.state !== "expired") {
      entry.state = "expired";
      entry.version++;
      db.assistant.put(b, { kind: "insight", id: entry.id, body: entry });
    }
  }
  return entries.filter((e) => !e.projectId || b.folders.some((f) => f.id === e.projectId));
}

export function visibleKnowledge(
  db: Pick<RecallStorage, "assistant" | "bots">,
  b: Bot,
  now: number,
) {
  return [
    ...knowledge(db, b, now),
    ...db.bots
      .list()
      .filter((other) => other.id !== b.id && !other.disabled)
      .flatMap((other) =>
        knowledge(db, other, now).filter((i) => i.scope === "account" && i.state === "accepted"),
      ),
  ];
}

export function recall(
  db: RecallStorage,
  bot: Bot,
  { projects, query, track = true }: { projects: string[]; query: string; track?: boolean },
) {
  const { context, markUsed } = prepareRecall(db, bot, { projects, query });
  if (track) markUsed();
  return context;
}

export function prepareRecall(
  db: RecallStorage,
  bot: Bot,
  { projects, query }: { projects: string[]; query: string },
) {
  const now = Date.now();
  const all = db.bots
    .list()
    .filter((b) => !b.disabled)
    .flatMap((b) =>
      knowledge(db, b, now)
        .filter(
          (e) =>
            e.state === "accepted" &&
            (e.scope === "account" ||
              (b.id === bot.id && (!e.projectId || projects.includes(e.projectId)))),
        )
        .map((e) => ({ b, e })),
    );
  const normalizedQuery = normalize(query);
  const points = (e: Insight) =>
    (e.projectId ? 4 : e.scope === "bot" ? 2 : 0) +
    Number(normalizedQuery.includes(normalize(e.key)));
  // The manually curated library takes precedence if both surfaces contain the same topic.
  const existing = db.botLibrary.context(bot, projects, query);
  const keys = new Set(existing.flatMap((m) => (m.key ? [normalize(m.key)] : [])));
  const selected = all
    .sort((a, b) => points(b.e) - points(a.e))
    .filter(({ e }) => {
      const key = normalize(e.key);
      if (keys.has(key) || existing.some((m) => normalize(m.text) === normalize(e.text)))
        return false;
      keys.add(key);
      return true;
    })
    .slice(0, 6);
  const reviewedPreferences = selected.map(({ e }) => ({
    key: e.key,
    text: e.text,
    projectId: e.projectId,
  }));
  return {
    context: { approvedMemories: existing, reviewedPreferences },
    markUsed() {
      for (const { b, e } of selected)
        db.assistant.put(b, {
          kind: "insight",
          id: e.id,
          body: {
            ...e,
            uses: e.uses + 1,
            lastUsed: new Date(now).toISOString(),
          },
        });
    },
  };
}

export function goals(db: ContextStorageSlice, bot: Bot) {
  const jobs = new Map(db.botJobs.list(bot.workspaceId, bot.id).map((j) => [j.id, j]));
  return db.goals.list(bot.workspaceId).map((g) => {
    const job = jobs.get(g.goalId);
    const tasks = db.goals.listTasks(g.goalId);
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
      progress: db.goals
        .listProgress(g.goalId, 4)
        .map((p) => redactSecrets(p.summary).slice(0, 200)),
      done,
      open: job
        ? job.steps.length - done
        : tasks.filter((t) => !["done", "cancelled"].includes(t.state)).length,
      updatedAt: job?.updatedAt ?? g.updatedAt,
      job: !!job,
    };
  });
}

export function goalContext(
  db: ContextStorageSlice,
  bot: Bot,
  { threadId, turnId }: { threadId?: string; turnId?: string },
) {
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
  const goal = db.goals
    .list(bot.workspaceId)
    .find(
      (g) => g.goalId === job?.id || db.assistant.get(bot, "goal", g.goalId)?.threadId === threadId,
    );
  if (!goal) return;
  const steps = db.botJobs
    .get(goal.goalId)
    ?.steps.map((s) => ({ id: s.id, status: s.status, dependsOn: s.dependsOn }));
  const tasks = db.goals
    .listTasks(goal.goalId)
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
      progress: db.goals.listProgress(goal.goalId, 5).map((p) => p.summary.slice(0, 200)),
    }),
  ).slice(0, 4000);
}
