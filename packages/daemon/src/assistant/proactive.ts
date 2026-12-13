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
import { assistantPolicy, type SkillRegistry } from "@kipivo/core";
import type {
  GoalProgressRecord,
  GoalRecord,
  GoalTaskRecord,
  RoutineRecord,
  ProactiveStorageSlice,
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

export interface RoutineTriggerResult {
  routineId: string;
  workspaceId: string;
  shouldWakeCodingAgent: boolean;
  nextRunAt: string;
}

export interface ProactiveOrchestratorOptions {
  storage: ProactiveStorageSlice;
  skills: SkillRegistry;
  stateDir: string;
  assistantName?: string;
  nowMs?: () => number;
  decisionProvider?: DecisionProvider;
  // Runs synchronously inside the transaction advancing the occurrence.
  recordRoutine: (routine: RoutineRecord, nextRunAt: string) => undefined;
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
  readonly #storage: ProactiveStorageSlice;
  readonly #skills: SkillRegistry;
  readonly #stateDir: string;
  readonly #assistantName: string;
  readonly #nowMs: () => number;
  readonly #recordRoutine: ProactiveOrchestratorOptions["recordRoutine"];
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
    this.#recordRoutine = options.recordRoutine;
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
    this.#storage.goals.insert(goal);
    return goal;
  }

  updateGoal(
    goalId: string,
    patch: Partial<
      Pick<GoalRecord, "title" | "state" | "domain" | "description" | "rules" | "doneWhen">
    >,
  ): GoalRecord {
    const existing = this.#storage.goals.get(goalId);
    if (!existing) throw new Error(`Goal not found: ${goalId}`);
    const updated: GoalRecord = {
      ...existing,
      ...patch,
      updatedAt: new Date(this.#nowMs()).toISOString(),
      revision: existing.revision + 1,
    };
    this.#storage.goals.update(updated);
    return updated;
  }

  listGoals(workspaceId: string): GoalRecord[] {
    return this.#storage.goals.list(workspaceId);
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
      this.#storage.goals.get(input.goalId)?.workspaceId !== input.workspaceId ||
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
    this.#storage.goals.insertTask(task);
    return task;
  }

  recordGoalProgress(input: {
    workspaceId: string;
    goalId: string;
    summary: string;
    content?: string;
  }): GoalProgressRecord {
    if (
      this.#storage.goals.get(input.goalId)?.workspaceId !== input.workspaceId ||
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
    this.#storage.goals.insertProgress(entry);
    return entry;
  }

  getGoalContext(goalId: string): GoalContextInput | null {
    const goal = this.#storage.goals.get(goalId);
    if (!goal) return null;
    return {
      goal,
      tasks: this.#storage.goals.listTasks(goalId),
      progress: this.#storage.goals.listProgress(goalId),
    };
  }

  // --- 3-Layer Conflict-Aware Memory (SQLite + Projected MEMORY.md) ---

  recordMemory(input: {
    workspaceId: string;
    key: string;
    value: string;
    sourceRef: string;
  }): StoredMemoryEntryRecord {
    const existing = this.#storage.memory.list(input.workspaceId);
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
    this.#storage.memory.upsert(stored);
    writeMemoryFile(this.workspaceMemoryDir(input.workspaceId), "project", ledger.renderMarkdown());
    return stored;
  }

  resolveMemoryConflict(input: {
    workspaceId: string;
    key: string;
    chosenValue: string;
    sourceRef: string;
  }): StoredMemoryEntryRecord | null {
    const existing = this.#storage.memory.list(input.workspaceId);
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
    this.#storage.memory.upsert(stored);
    writeMemoryFile(this.workspaceMemoryDir(input.workspaceId), "project", ledger.renderMarkdown());
    return stored;
  }

  listMemory(workspaceId: string): StoredMemoryEntryRecord[] {
    return this.#storage.memory.list(workspaceId);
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

    const bot = this.#storage.bots.forWorkspace(input.workspaceId);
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
        ? this.#storage.goals
            .list(input.workspaceId)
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
    const activeGoals = this.#storage.goals
      .list(input.workspaceId)
      .filter((g) => g.state === "active");

    const candidateGoals = activeGoals.map((goal) => {
      const progress = this.#storage.goals.listProgress(goal.goalId, 3);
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
    if (input.goalId && this.#storage.goals.get(input.goalId)?.workspaceId !== input.workspaceId)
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
    this.#storage.routines.insert(routine);
    return routine;
  }

  listRoutines(workspaceId: string): RoutineRecord[] {
    return this.#storage.routines.list(workspaceId);
  }

  async evaluateDueRoutines(
    nowMs: number = this.#nowMs(),
    options: {
      signal?: AbortSignal;
      onError?: (error: unknown) => void;
    } = {},
  ): Promise<RoutineTriggerResult[]> {
    const nowIso = new Date(nowMs).toISOString();
    const due = this.#storage.routines.listDue(nowIso);
    const results: RoutineTriggerResult[] = [];
    const errors: unknown[] = [];

    for (const routine of due) {
      if (options.signal?.aborted) break;
      try {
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
        if (options.signal?.aborted) break;
        // No await between claiming this exact occurrence and writing the inbox.
        // A stale evaluation or failed write leaves other routines independent.
        const committed = this.#storage.runInTransaction(() => {
          if (
            !this.#storage.routines.markTriggered({
              routineId: routine.routineId,
              expectedAt: routine.nextRunAt,
              lastRunAt: nowIso,
              nextRunAt,
            })
          )
            return false;
          if (evalRes.shouldWakeCodingAgent) this.#recordRoutine(routine, nextRunAt);
          return true;
        });
        if (!committed) continue;
        results.push({
          routineId: routine.routineId,
          workspaceId: routine.workspaceId,
          shouldWakeCodingAgent: evalRes.shouldWakeCodingAgent,
          nextRunAt,
        });
      } catch (error) {
        if (options.onError) options.onError(error);
        else errors.push(error);
      }
    }

    if (errors.length) throw new AggregateError(errors, "Routine evaluation failed");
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

    const gate = assistantPolicy.evaluateNotificationGate({
      urgency: candidate.urgency,
      desktopActive: candidate.desktopActive,
      currentHour: new Date(nowMs).getUTCHours(),
      quietStartHour: this.#notificationPolicy.quietHoursStartUtc,
      quietEndHour: this.#notificationPolicy.quietHoursEndUtc,
      recentCount,
      maxPerHour: this.#notificationPolicy.maxNotificationsPerHour,
    });

    if (gate.decision === "notify_now") {
      this.#recentNotificationTimestamps.push(nowMs);
    }

    return {
      decision: gate.decision,
      reason: gate.reason,
      contentFreePayload: gate.decision === "suppress" ? null : contentFreePayload,
    };
  }
}
