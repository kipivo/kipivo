import { canTransition, isTerminal, type RpcOutput } from "@kipivo/protocol";

type Bot = RpcOutput["bots"]["list"][number];
type Activity = RpcOutput["bots"]["activity"];
type Message = RpcOutput["messages"]["list"][number];
type RecentRun = RpcOutput["runs"]["listWorkspace"][number];
export type ActiveRun = Activity["runs"][number];
type WorkbenchRun = Pick<RecentRun, "id" | "status"> & Partial<RecentRun>;

export function groupBotThreads(
  bots: readonly Bot[],
  projects: ReadonlyMap<string, string>,
  activity: Pick<Activity, "runs" | "approvals"> | undefined,
  search: string,
  now: number,
) {
  const running = new Set(activity?.runs.map(({ botId }) => botId));
  const pending = new Set(activity?.approvals.map(({ botId }) => botId));
  const query = search.trim().toLocaleLowerCase();
  const groups = {
    working: [] as Bot[],
    settled: [] as Bot[],
    snoozed: [] as Bot[],
  };
  for (const bot of bots) {
    const project = projects.get(bot.defaultProjectId ?? "");
    if (
      query &&
      ![bot.name, project, bot.defaultExecutor, bot.defaultModel].some((field) =>
        field?.toLocaleLowerCase().includes(query),
      )
    )
      continue;
    const snoozed = bot.snoozedUntil && Date.parse(bot.snoozedUntil) > now;
    if (running.has(bot.id) || pending.has(bot.id)) groups.working.push(bot);
    else if (snoozed) groups.snoozed.push(bot);
    else groups.settled.push(bot);
  }
  return { groups, running, pending };
}

export function groupExecutionMessages(messages: readonly Message[], focusedMessage?: string) {
  const groups: { messages: Message[]; execution: boolean; focused: boolean }[] = [];
  for (const message of messages) {
    const execution = message.kind === "subagent_result" || message.kind === "run_card";
    const focused = focusedMessage === message.id;
    const previous = groups.at(-1);
    if (execution && previous?.execution) {
      previous.messages.push(message);
      previous.focused ||= focused;
    } else {
      groups.push({ messages: [message], execution, focused });
    }
  }
  return groups;
}

export function getLiveWork(messages: readonly Message[], runs: readonly ActiveRun[]) {
  const turns = messages.filter(
    ({ cloudTurnStatus }) => cloudTurnStatus === "queued" || cloudTurnStatus === "running",
  );
  const executingRuns = runs.filter(
    ({ status }) => !isTerminal(status) && status !== "awaiting_review",
  );
  const run = executingRuns.find(({ status }) =>
    canTransition(status, status === "queued" ? "cancelled" : "cancelling"),
  );
  const turn = turns.at(-1);
  return {
    count: turns.length + executingRuns.length,
    stop: turn
      ? ({ kind: "turn", id: turn.id } as const)
      : run
        ? ({ kind: "run", id: run.id, title: run.title } as const)
        : undefined,
  };
}

export function getRunLineage(
  recent: readonly RecentRun[],
  active: readonly ActiveRun[],
  extraDetails: readonly (RecentRun | undefined)[],
) {
  const runs = new Map<string, WorkbenchRun>(recent.map((run) => [run.id, run]));
  for (const run of extraDetails) {
    if (run) runs.set(run.id, run);
  }
  for (const run of active) {
    if (!runs.has(run.id)) runs.set(run.id, run);
  }
  const newest = [...runs.values()].sort(
    (a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? "") || b.id.localeCompare(a.id),
  );
  const working = newest.filter(({ status }) => !isTerminal(status));
  const visible = [...working, ...newest.filter(({ status }) => isTerminal(status)).slice(0, 8)];
  const visibleIds = new Set(visible.map(({ id }) => id));
  const children = new Map<string, WorkbenchRun[]>();
  for (const run of visible) {
    if (!run.parentRunId || !visibleIds.has(run.parentRunId)) continue;
    const siblings = children.get(run.parentRunId) ?? [];
    siblings.push(run);
    children.set(run.parentRunId, siblings);
  }

  const visited = new Set<string>();
  const lineage: { run: WorkbenchRun; depth: number }[] = [];
  function add(run: WorkbenchRun, depth: number) {
    if (visited.has(run.id)) return;
    visited.add(run.id);
    lineage.push({ run, depth });
    for (const child of children.get(run.id) ?? []) add(child, depth + 1);
  }
  for (const run of visible) {
    if (!run.parentRunId || !visibleIds.has(run.parentRunId)) add(run, 0);
  }
  // Keep older or incomplete lineage links inspectable.
  for (const run of visible) add(run, 0);
  return {
    lineage,
    current: working.find(({ parentRunId }) => !parentRunId) ?? working[0] ?? newest[0],
  };
}

export function duplicateBotName(name: string, suffix: string, maxLength = 200) {
  const cleanSuffix = ` (${suffix.trim()})`;
  const cleanName = name.trim();
  const limit = Math.max(1, maxLength - cleanSuffix.length);
  return `${cleanName.slice(0, limit).trimEnd()}${cleanSuffix}`;
}

export function tomorrowMorningIso(now: number) {
  const date = new Date(now);
  date.setDate(date.getDate() + 1);
  date.setHours(9, 0, 0, 0);
  return date.toISOString();
}

export function nextBotAfterDelete(bots: readonly { id: string }[], deletedId: string) {
  const index = bots.findIndex(({ id }) => id === deletedId);
  if (index === -1) return bots[0]?.id;
  return bots[index + 1]?.id ?? bots[index - 1]?.id;
}
