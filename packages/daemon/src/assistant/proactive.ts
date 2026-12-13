import { recall } from "./assistant-memory.js";
import { goalContext } from "../shared/context-recall.js";
import { randomUUID } from "node:crypto";
import path from "node:path";
import {
  compileConversationContext,
  compileDecisionContext,
  ConflictAwareMemoryStore,
  contentDigest,
  type CompiledConversationContext,
  type CompiledDecisionContext,
  type ContextBaseline,
  type ContextSkillEntry,
  type DecisionAction,
  type GoalContextInput,
  type HistoryRunRecord,
  type IncomingDecisionEvent,
} from "@kipivo/context";
import { readMemoryFile, writeMemoryFile } from "@kipivo/context/node";
import type { HarnessRunContext, SkillRegistry } from "@kipivo/core";
import type {
  GoalProgressRecord,
  GoalRecord,
  GoalTaskRecord,
  RoutineRecord,
  SqliteStorage,
  StoredMemoryEntryRecord,
} from "@kipivo/storage";

export type NotificationOutcome = "notify_now" | "defer" | "in_app_only" | "suppress";

export interface NotificationPolicyConfig {
  quietHoursStartUtc?: number; // 0..23
  quietHoursEndUtc?: number; // 0..23
  maxNotificationsPerHour?: number;
}

export interface NotificationCandidate {
  workspaceId: string;
  category: "approval_required" | "goal_progress" | "run_failed" | "routine_digest";
  urgency: "high" | "normal" | "low";
  desktopActive: boolean;
  /** Content-free deep link target (never includes source code or raw prompts). */
  deepLinkPath: string;
  shortTitle: string;
}

export interface NotificationEvaluation {
  decision: NotificationOutcome;
  reason: string;
  contentFreePayload: {
    title: string;
    category: NotificationCandidate["category"];
    deepLinkPath: string;
  } | null;
}

export interface DecisionProvider {
  decide(compiled: CompiledDecisionContext): Promise<
    Array<{
      requestId: string;
      eventId: string;
      targetGoalId: string;
      action: DecisionAction;
      reason: string;
    }>
  >;
}

export interface ProactiveOrchestratorOptions {
  storage: SqliteStorage;
  skills: SkillRegistry;
  stateDir: string;
  assistantName?: string;
  nowMs?: () => number;
  decisionProvider?: DecisionProvider;
  notificationPolicy?: NotificationPolicyConfig;
}

const DEFAULT_DECISION_PROVIDER: DecisionProvider = {
  async decide(compiled) {
    const lowerShared = compiled.sharedContextText.toLowerCase();
    return compiled.questions.map((q) => {
      let action: DecisionAction = "record";
      let reason = "Informational event recorded without waking coding agent";

      if (lowerShared.includes("approval") || lowerShared.includes("confirm")) {
        action = "ask_human";
        reason = "Requires human confirmation";
      } else if (
        lowerShared.includes("failed") ||
        lowerShared.includes("error") ||
        lowerShared.includes("urgent") ||
        lowerShared.includes("routine")
      ) {
        action = "do";
        reason = "Actionable failure or due routine matched active goal";
      } else if (lowerShared.includes("pending") || lowerShared.includes("blocked")) {
        action = "wait";
        reason = "Waiting for external dependency to settle";
      }

      return {
        requestId: q.requestId,
        eventId: q.eventId,
        targetGoalId: q.targetGoalId,
        action,
        reason,
      };
    });
  },
};

export class ProactiveOrchestrator {
  readonly #storage: SqliteStorage;
  readonly #skills: SkillRegistry;
  readonly #stateDir: string;
  readonly #assistantName: string;
  readonly #nowMs: () => number;
  readonly #decisionProvider: DecisionProvider;
  readonly #notificationPolicy: Required<NotificationPolicyConfig>;
  readonly #baselines = new Map<string, ContextBaseline>();
  readonly #recentNotificationTimestamps: number[] = [];

  constructor(options: ProactiveOrchestratorOptions) {
    this.#storage = options.storage;
    this.#skills = options.skills;
    this.#stateDir = options.stateDir;
    this.#assistantName = options.assistantName ?? "Kipivo";
    this.#nowMs = options.nowMs ?? (() => Date.now());
    this.#decisionProvider = options.decisionProvider ?? DEFAULT_DECISION_PROVIDER;
    this.#notificationPolicy = {
      quietHoursStartUtc: options.notificationPolicy?.quietHoursStartUtc ?? 23,
      quietHoursEndUtc: options.notificationPolicy?.quietHoursEndUtc ?? 7,
      maxNotificationsPerHour: options.notificationPolicy?.maxNotificationsPerHour ?? 6,
    };
  }

  workspaceMemoryDir(workspaceId: string): string {
    return path.join(this.#stateDir, "workspaces", workspaceId.replace(/[^a-zA-Z0-9._-]/g, "_"));
  }

  // --- Goals, Tasks & Progress (Persisted in SQLite, Survives Restart) ---

  createGoal(input: {
    workspaceId: string;
    title: string;
    kind?: "outcome" | "ongoing";
    domain?: string | null;
    description?: string | null;
    rules?: string[];
    doneWhen?: string[];
  }): GoalRecord {
    const nowIso = new Date(this.#nowMs()).toISOString();
    const goal: GoalRecord = {
      goalId: `goal_${randomUUID().replaceAll("-", "").slice(0, 16)}`,
      workspaceId: input.workspaceId,
      title: input.title,
      kind: input.kind ?? "outcome",
      state: "active",
      domain: input.domain ?? null,
      description: input.description ?? null,
      rules: input.rules ?? [],
      doneWhen: input.doneWhen ?? [],
      createdAt: nowIso,
      updatedAt: nowIso,
      revision: 1,
    };
    this.#storage.insertGoal(goal);
    return goal;
  }

  updateGoal(
    goalId: string,
    patch: Partial<
      Pick<GoalRecord, "title" | "state" | "domain" | "description" | "rules" | "doneWhen">
    >,
  ): GoalRecord {
    const existing = this.#storage.getGoal(goalId);
    if (!existing) throw new Error(`Goal not found: ${goalId}`);
    const updated: GoalRecord = {
      ...existing,
      ...patch,
      updatedAt: new Date(this.#nowMs()).toISOString(),
      revision: existing.revision + 1,
    };
    this.#storage.updateGoal(updated);
    return updated;
  }

  listGoals(workspaceId: string): GoalRecord[] {
    return this.#storage.listGoals(workspaceId);
  }

  addGoalTask(input: {
    workspaceId: string;
    goalId: string;
    worker?: "human" | "agent";
    state?: GoalTaskRecord["state"];
    title: string;
    description?: string;
    doneWhen?: string[];
    blockedBy?: string[];
    checkAt?: string | null;
    dueAt?: string | null;
    confirmationSummary?: string | null;
  }): GoalTaskRecord {
    const nowIso = new Date(this.#nowMs()).toISOString();
    if (
      this.#storage.getGoal(input.goalId)?.workspaceId !== input.workspaceId ||
      this.#storage.botJobs.get(input.goalId)
    )
      throw new Error("UNAUTHORIZED_SCOPE");
    const task: GoalTaskRecord = {
      taskId: `gtask_${randomUUID().replaceAll("-", "").slice(0, 16)}`,
      workspaceId: input.workspaceId,
      goalId: input.goalId,
      worker: input.worker ?? "agent",
      state: input.state ?? "open",
      title: input.title,
      ...(input.description ? { description: input.description } : {}),
      doneWhen: input.doneWhen ?? [],
      blockedBy: input.blockedBy ?? [],
      checkAt: input.checkAt ?? null,
      dueAt: input.dueAt ?? null,
      confirmationSummary: input.confirmationSummary ?? null,
      createdAt: nowIso,
      updatedAt: nowIso,
      revision: 1,
    };
    this.#storage.insertGoalTask(task);
    return task;
  }

  recordGoalProgress(input: {
    workspaceId: string;
    goalId: string;
    summary: string;
    content?: string;
  }): GoalProgressRecord {
    if (
      this.#storage.getGoal(input.goalId)?.workspaceId !== input.workspaceId ||
      this.#storage.botJobs.get(input.goalId)
    )
      throw new Error("UNAUTHORIZED_SCOPE");
    const entry: GoalProgressRecord = {
      progressId: `prog_${randomUUID().replaceAll("-", "").slice(0, 16)}`,
      workspaceId: input.workspaceId,
      goalId: input.goalId,
      recordedAt: new Date(this.#nowMs()).toISOString(),
      summary: input.summary,
      ...(input.content ? { content: input.content } : {}),
    };
    this.#storage.insertGoalProgress(entry);
    return entry;
  }

  getGoalContext(goalId: string): GoalContextInput | null {
    const goal = this.#storage.getGoal(goalId);
    if (!goal) return null;
    return {
      goal,
      tasks: this.#storage.listGoalTasks(goalId),
      progress: this.#storage.listGoalProgress(goalId),
    };
  }

  // --- 3-Layer Conflict-Aware Memory (SQLite + Projected MEMORY.md) ---

  recordMemory(input: {
    workspaceId: string;
    key: string;
    value: string;
    sourceRef: string;
  }): StoredMemoryEntryRecord {
    const existing = this.#storage.listMemoryEntries(input.workspaceId);
    const ledger = new ConflictAwareMemoryStore(existing);
    const recordedAt = new Date(this.#nowMs()).toISOString();
    const updated = ledger.record({
      id: `mem_${randomUUID().replaceAll("-", "").slice(0, 16)}`,
      key: input.key,
      value: input.value,
      sourceRef: input.sourceRef,
      recordedAt,
    });
    const stored: StoredMemoryEntryRecord = {
      ...updated,
      workspaceId: input.workspaceId,
    };
    this.#storage.upsertMemoryEntry(stored);
    writeMemoryFile(this.workspaceMemoryDir(input.workspaceId), "project", ledger.renderMarkdown());
    return stored;
  }

  resolveMemoryConflict(input: {
    workspaceId: string;
    key: string;
    chosenValue: string;
    sourceRef: string;
  }): StoredMemoryEntryRecord | null {
    const existing = this.#storage.listMemoryEntries(input.workspaceId);
    const ledger = new ConflictAwareMemoryStore(existing);
    const resolved = ledger.resolveConflict({
      key: input.key,
      chosenValue: input.chosenValue,
      sourceRef: input.sourceRef,
      resolvedAt: new Date(this.#nowMs()).toISOString(),
    });
    if (!resolved) return null;
    const stored: StoredMemoryEntryRecord = {
      ...resolved,
      workspaceId: input.workspaceId,
    };
    this.#storage.upsertMemoryEntry(stored);
    writeMemoryFile(this.workspaceMemoryDir(input.workspaceId), "project", ledger.renderMarkdown());
    return stored;
  }

  listMemory(workspaceId: string): StoredMemoryEntryRecord[] {
    return this.#storage.listMemoryEntries(workspaceId);
  }

  // --- Multi-Turn Context Compilation & Harness Integration ---

  compileTurn(input: {
    workspaceId: string;
    conversationId: string;
    purpose: "main" | "goal" | "task";
    goalId?: string;
    userMessage?: string;
    historyRuns?: readonly HistoryRunRecord[];
    incomingMaterials?: ReadonlyArray<{ sourceLabel: string; body: string }>;
    isRunningSteer?: boolean;
    steeringNoticeSent?: boolean;
  }): CompiledConversationContext {
    const memDir = this.workspaceMemoryDir(input.workspaceId);
    const agentFile = readMemoryFile(memDir, "agent");
    const userFile = readMemoryFile(memDir, "user");
    const memoryFile = readMemoryFile(memDir, "project");

    const bot = this.#storage.getWorkspaceBot(input.workspaceId);
    const skillEntries: ContextSkillEntry[] = this.#skills
      .listSummaries()
      .filter((s) => !bot || bot.skills.includes(s.name))
      .map((s) => ({
        name: s.name,
        description: s.description,
        scope: s.scope,
        sourcePath: s.sourcePath,
        contentDigest: contentDigest(`${s.name}:${s.description}:${s.sourcePath}`),
      }));

    const activeGoalsSummary =
      input.purpose === "main"
        ? this.#storage
            .listGoals(input.workspaceId)
            .filter((g) => g.state === "active")
            .map((g) => ({
              goalId: g.goalId,
              title: g.title,
              shortDescription: g.description ?? "",
            }))
        : undefined;

    const goalContext = input.goalId ? (this.getGoalContext(input.goalId) ?? undefined) : undefined;
    const baseline = this.#baselines.get(input.conversationId) ?? null;

    return compileConversationContext({
      conversationId: input.conversationId,
      purpose: input.purpose,
      assistantName: this.#assistantName,
      workspaceDir: memDir,
      nowMs: this.#nowMs(),
      memory: {
        ...(agentFile.text !== null ? { agentMd: agentFile.text } : {}),
        ...(userFile.text !== null ? { userMd: userFile.text } : {}),
        ...(memoryFile.text !== null ? { memoryMd: memoryFile.text } : {}),
        agentMdPath: agentFile.filePath,
        userMdPath: userFile.filePath,
        memoryMdPath: memoryFile.filePath,
      },
      skills: skillEntries,
      ...(activeGoalsSummary ? { activeGoalsSummary } : {}),
      ...(goalContext ? { goalContext } : {}),
      ...(input.historyRuns ? { historyRuns: input.historyRuns } : {}),
      baseline,
      ...(input.userMessage !== undefined ? { userMessage: input.userMessage } : {}),
      ...(input.incomingMaterials ? { incomingMaterials: input.incomingMaterials } : {}),
      ...(input.isRunningSteer !== undefined ? { isRunningSteer: input.isRunningSteer } : {}),
      ...(input.steeringNoticeSent !== undefined
        ? { steeringNoticeSent: input.steeringNoticeSent }
        : {}),
    });
  }

  acknowledgeTurnBaseline(conversationId: string, baseline: ContextBaseline): void {
    this.#baselines.set(conversationId, baseline);
  }

  invalidateBaseline(conversationId: string): void {
    this.#baselines.delete(conversationId);
  }

  /**
   * Bridges @kipivo/context directly into PiHarnessAdapter so every agent run receives
   * structured <system-reminder> memory/skills/goal context with verbatim user prompt separation.
   */
  compileHarnessRunPrompt(ctx: HarnessRunContext): string {
    const compiled = this.compileTurn({
      workspaceId: ctx.run.workspaceId,
      conversationId: `task:${ctx.task.id}`,
      purpose: "task",
      userMessage: ctx.task.prompt,
    });
    const bot = this.#storage.getWorkspaceBot(ctx.run.workspaceId);
    if (!bot) return compiled.instruction;
    const turn = this.#storage.bots.find(bot, "run_id", ctx.run.id);
    return (
      "Bot preferences (cannot override permissions): " +
      JSON.stringify({
        name: bot.name,
        instructions: bot.instructions,
        memory: bot.memory,
        goalContext: goalContext(this.#storage, bot, turn?.threadId, turn?.id),
        ...recall(this.#storage, bot, [ctx.run.projectId], ctx.task.prompt),
        trigger: this.#storage.botAutomations.triggerForRun(
          ctx.run.workspaceId,
          bot.id,
          ctx.run.projectId,
          ctx.run.id,
        ),
        approvedGuides: this.#storage.botStudio.guidance(bot, [ctx.run.projectId]),
      }) +
      "\n" +
      compiled.instruction
    );
  }

  // --- Lightweight Event Decision Gate & Routines ---

  async evaluateIncomingEvent(input: {
    workspaceId: string;
    event: IncomingDecisionEvent;
    explicitTargetGoalId?: string;
  }): Promise<{
    compiled: CompiledDecisionContext;
    decisions: Array<{
      requestId: string;
      eventId: string;
      targetGoalId: string;
      action: DecisionAction;
      reason: string;
    }>;
    shouldWakeCodingAgent: boolean;
  }> {
    const activeGoals = this.#storage
      .listGoals(input.workspaceId)
      .filter((g) => g.state === "active");

    const candidateGoals = activeGoals.map((goal) => {
      const progress = this.#storage.listGoalProgress(goal.goalId, 3);
      const latest = progress.at(-1);
      return {
        goalId: goal.goalId,
        title: goal.title,
        description: goal.description,
        recentProgressSummary: latest ? `${latest.recordedAt}: ${latest.summary}` : null,
      };
    });

    const userFile = readMemoryFile(this.workspaceMemoryDir(input.workspaceId), "user");
    const compiled = compileDecisionContext({
      events: [input.event],
      candidateGoals,
      ...(userFile.text ? { userProfile: userFile.text } : {}),
      ...(input.explicitTargetGoalId ? { explicitTargetGoalId: input.explicitTargetGoalId } : {}),
    });

    const decisions =
      compiled.questions.length > 0 ? await this.#decisionProvider.decide(compiled) : [];
    const shouldWakeCodingAgent = decisions.some((d) => d.action === "do");

    return { compiled, decisions, shouldWakeCodingAgent };
  }

  createRoutine(input: {
    workspaceId: string;
    goalId?: string | null;
    name: string;
    intervalSeconds: number;
    prompt: string;
  }): RoutineRecord {
    const now = this.#nowMs();
    const nowIso = new Date(now).toISOString();
    const nextRunAt = new Date(now + input.intervalSeconds * 1000).toISOString();
    if (input.goalId && this.#storage.getGoal(input.goalId)?.workspaceId !== input.workspaceId)
      throw new Error("UNAUTHORIZED_SCOPE");
    const routine: RoutineRecord = {
      routineId: `rtn_${randomUUID().replaceAll("-", "").slice(0, 16)}`,
      workspaceId: input.workspaceId,
      goalId: input.goalId ?? null,
      name: input.name,
      intervalSeconds: input.intervalSeconds,
      prompt: input.prompt,
      enabled: true,
      lastRunAt: null,
      nextRunAt,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    this.#storage.insertRoutine(routine);
    return routine;
  }

  listRoutines(workspaceId: string): RoutineRecord[] {
    return this.#storage.listRoutines(workspaceId);
  }

  async evaluateDueRoutines(nowMs: number = this.#nowMs()): Promise<
    Array<{
      routineId: string;
      workspaceId: string;
      shouldWakeCodingAgent: boolean;
      nextRunAt: string;
    }>
  > {
    const nowIso = new Date(nowMs).toISOString();
    const due = this.#storage.listDueRoutines(nowIso);
    const results: Array<{
      routineId: string;
      workspaceId: string;
      shouldWakeCodingAgent: boolean;
      nextRunAt: string;
    }> = [];

    for (const routine of due) {
      const evalRes = await this.evaluateIncomingEvent({
        workspaceId: routine.workspaceId,
        ...(routine.goalId ? { explicitTargetGoalId: routine.goalId } : {}),
        event: {
          eventId: `evt_rtn_${routine.routineId}_${nowMs}`,
          source: "routine",
          occurredAt: nowIso,
          body: `Routine "${routine.name}" due: ${routine.prompt}`,
        },
      });
      const nextRunAt = new Date(nowMs + routine.intervalSeconds * 1000).toISOString();
      this.#storage.markRoutineTriggered(routine.routineId, nowIso, nextRunAt);
      results.push({
        routineId: routine.routineId,
        workspaceId: routine.workspaceId,
        shouldWakeCodingAgent: evalRes.shouldWakeCodingAgent,
        nextRunAt,
      });
    }

    return results;
  }

  // --- Noise-Gated Notification Policy (Content-Free Push, Section 10.6) ---

  evaluateNotificationPolicy(
    candidate: NotificationCandidate,
    nowMs: number = this.#nowMs(),
  ): NotificationEvaluation {
    const oneHourAgo = nowMs - 60 * 60_000;
    const recentCount = this.#recentNotificationTimestamps.filter(
      (ts) => ts >= oneHourAgo && ts <= nowMs,
    ).length;

    const contentFreePayload = {
      title: candidate.shortTitle.slice(0, 80),
      category: candidate.category,
      deepLinkPath: candidate.deepLinkPath,
    };

    if (candidate.desktopActive && candidate.urgency !== "high") {
      return {
        decision: "in_app_only",
        reason: "Desktop session is active; avoid redundant remote push",
        contentFreePayload,
      };
    }

    if (isWithinQuietHours(nowMs, this.#notificationPolicy) && candidate.urgency !== "high") {
      return {
        decision: "defer",
        reason: "Within configured quiet hours",
        contentFreePayload,
      };
    }

    if (
      recentCount >= this.#notificationPolicy.maxNotificationsPerHour &&
      candidate.urgency !== "high"
    ) {
      return {
        decision: "suppress",
        reason: "Hourly notification frequency budget exceeded",
        contentFreePayload: null,
      };
    }

    this.#recentNotificationTimestamps.push(nowMs);
    return {
      decision: "notify_now",
      reason: "Passed urgency, quiet-hours, activity, and rate-budget checks",
      contentFreePayload,
    };
  }
}

function isWithinQuietHours(nowMs: number, policy: Required<NotificationPolicyConfig>): boolean {
  const hour = new Date(nowMs).getUTCHours();
  const start = policy.quietHoursStartUtc;
  const end = policy.quietHoursEndUtc;
  if (start === end) return false;
  if (start < end) {
    return hour >= start && hour < end;
  }
  return hour >= start || hour < end;
}
