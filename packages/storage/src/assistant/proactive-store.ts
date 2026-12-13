import type { DatabaseSync } from "node:sqlite";
export interface GoalRecord {
  goalId: string;
  workspaceId: string;
  title: string;
  kind: "outcome" | "ongoing";
  state: "active" | "paused" | "completed" | "archived";
  domain: string | null;
  description: string | null;
  rules: string[];
  doneWhen: string[];
  createdAt: string;
  updatedAt: string;
  revision: number;
}

export interface GoalTaskRecord {
  taskId: string;
  workspaceId: string;
  goalId: string;
  worker: "human" | "agent";
  state: "open" | "in_progress" | "awaiting_confirmation" | "done" | "cancelled";
  title: string;
  description?: string;
  doneWhen: string[];
  blockedBy: string[];
  checkAt: string | null;
  dueAt: string | null;
  confirmationSummary?: string | null;
  createdAt: string;
  updatedAt: string;
  revision: number;
}

export interface GoalProgressRecord {
  progressId: string;
  workspaceId: string;
  goalId: string;
  recordedAt: string;
  summary: string;
  content?: string;
}

export interface RoutineRecord {
  routineId: string;
  workspaceId: string;
  goalId: string | null;
  name: string;
  intervalSeconds: number;
  prompt: string;
  enabled: boolean;
  lastRunAt: string | null;
  nextRunAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface StoredMemoryEntryRecord {
  id: string;
  workspaceId: string;
  key: string;
  value: string;
  sourceRef: string;
  recordedAt: string;
  conflict: boolean;
  conflictingValues: string[];
}

export class ProactiveStore {
  constructor(private readonly db: DatabaseSync) {}
  // --- Phase 6: Proactive Harness (Goals, Goal Tasks, Progress, Routines, Memory) ---

  insertGoal(goal: GoalRecord): void {
    this.db
      .prepare(
        `INSERT INTO goals (
          id, workspace_id, title, kind, state, domain, description, rules_json, done_when_json, created_at, updated_at, revision
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        goal.goalId,
        goal.workspaceId,
        goal.title,
        goal.kind,
        goal.state,
        goal.domain,
        goal.description,
        JSON.stringify(goal.rules),
        JSON.stringify(goal.doneWhen),
        goal.createdAt,
        goal.updatedAt,
        goal.revision,
      );
  }

  getGoal(goalId: string): GoalRecord | null {
    const row = this.db.prepare("SELECT * FROM goals WHERE id = ?").get(goalId) as
      | GoalRow
      | undefined;
    return row ? mapGoalRow(row) : null;
  }

  listGoals(workspaceId: string): GoalRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM goals WHERE workspace_id = ? ORDER BY created_at ASC, id ASC")
      .all(workspaceId) as unknown as GoalRow[];
    return rows.map(mapGoalRow);
  }

  updateGoal(goal: GoalRecord): void {
    this.db
      .prepare(
        `UPDATE goals
         SET title = ?, kind = ?, state = ?, domain = ?, description = ?,
             rules_json = ?, done_when_json = ?, updated_at = ?, revision = ?
         WHERE id = ?`,
      )
      .run(
        goal.title,
        goal.kind,
        goal.state,
        goal.domain,
        goal.description,
        JSON.stringify(goal.rules),
        JSON.stringify(goal.doneWhen),
        goal.updatedAt,
        goal.revision,
        goal.goalId,
      );
  }

  insertGoalTask(task: GoalTaskRecord): void {
    this.db
      .prepare(
        `INSERT INTO goal_tasks (
          id, workspace_id, goal_id, worker, state, title, description, done_when_json,
          blocked_by_json, check_at, due_at, confirmation_summary, created_at, updated_at, revision
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        task.taskId,
        task.workspaceId,
        task.goalId,
        task.worker,
        task.state,
        task.title,
        task.description ?? null,
        JSON.stringify(task.doneWhen),
        JSON.stringify(task.blockedBy),
        task.checkAt,
        task.dueAt,
        task.confirmationSummary ?? null,
        task.createdAt,
        task.updatedAt,
        task.revision,
      );
  }

  listGoalTasks(goalId: string): GoalTaskRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM goal_tasks WHERE goal_id = ? ORDER BY created_at ASC, id ASC")
      .all(goalId) as unknown as GoalTaskRow[];
    return rows.map(mapGoalTaskRow);
  }

  updateGoalTask(task: GoalTaskRecord): void {
    this.db
      .prepare(
        `UPDATE goal_tasks
         SET worker = ?, state = ?, title = ?, description = ?, done_when_json = ?,
             blocked_by_json = ?, check_at = ?, due_at = ?, confirmation_summary = ?,
             updated_at = ?, revision = ?
         WHERE id = ?`,
      )
      .run(
        task.worker,
        task.state,
        task.title,
        task.description ?? null,
        JSON.stringify(task.doneWhen),
        JSON.stringify(task.blockedBy),
        task.checkAt,
        task.dueAt,
        task.confirmationSummary ?? null,
        task.updatedAt,
        task.revision,
        task.taskId,
      );
  }

  insertGoalProgress(entry: GoalProgressRecord): void {
    this.db
      .prepare(
        `INSERT INTO goal_progress (id, workspace_id, goal_id, recorded_at, summary, content)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        entry.progressId,
        entry.workspaceId,
        entry.goalId,
        entry.recordedAt,
        entry.summary,
        entry.content ?? null,
      );
  }

  listGoalProgress(goalId: string, limit = 50): GoalProgressRecord[] {
    const rows = this.db
      .prepare(
        `SELECT id, workspace_id, goal_id, recorded_at, summary, content
         FROM goal_progress
         WHERE goal_id = ?
         ORDER BY recorded_at DESC, rowid DESC
         LIMIT ?`,
      )
      .all(goalId, limit) as Array<{
      id: string;
      workspace_id: string;
      goal_id: string;
      recorded_at: string;
      summary: string;
      content: string | null;
    }>;
    return rows.reverse().map((row) => ({
      progressId: row.id,
      workspaceId: row.workspace_id,
      goalId: row.goal_id,
      recordedAt: row.recorded_at,
      summary: row.summary,
      ...(row.content ? { content: row.content } : {}),
    }));
  }

  insertRoutine(routine: RoutineRecord): void {
    this.db
      .prepare(
        `INSERT INTO routines (
          id, workspace_id, goal_id, name, interval_seconds, prompt, enabled,
          last_run_at, next_run_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        routine.routineId,
        routine.workspaceId,
        routine.goalId,
        routine.name,
        routine.intervalSeconds,
        routine.prompt,
        routine.enabled ? 1 : 0,
        routine.lastRunAt,
        routine.nextRunAt,
        routine.createdAt,
        routine.updatedAt,
      );
  }

  listRoutines(workspaceId: string): RoutineRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM routines WHERE workspace_id = ? ORDER BY created_at ASC, id ASC")
      .all(workspaceId) as unknown as RoutineRow[];
    return rows.map(mapRoutineRow);
  }

  listDueRoutines(nowIso: string): RoutineRecord[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM routines WHERE enabled = 1 AND next_run_at <= ? ORDER BY next_run_at ASC",
      )
      .all(nowIso) as unknown as RoutineRow[];
    return rows.map(mapRoutineRow);
  }

  markRoutineTriggered(routineId: string, lastRunAt: string, nextRunAt: string): void {
    this.db
      .prepare("UPDATE routines SET last_run_at = ?, next_run_at = ?, updated_at = ? WHERE id = ?")
      .run(lastRunAt, nextRunAt, lastRunAt, routineId);
  }

  upsertMemoryEntry(entry: StoredMemoryEntryRecord): void {
    this.db
      .prepare(
        `INSERT INTO memory_entries (
          id, workspace_id, mem_key, value, source_ref, recorded_at, conflict, conflicting_values_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(workspace_id, mem_key) DO UPDATE SET
          value = excluded.value,
          source_ref = excluded.source_ref,
          recorded_at = excluded.recorded_at,
          conflict = excluded.conflict,
          conflicting_values_json = excluded.conflicting_values_json`,
      )
      .run(
        entry.id,
        entry.workspaceId,
        entry.key,
        entry.value,
        entry.sourceRef,
        entry.recordedAt,
        entry.conflict ? 1 : 0,
        JSON.stringify(entry.conflictingValues),
      );
  }

  listMemoryEntries(workspaceId: string): StoredMemoryEntryRecord[] {
    const rows = this.db
      .prepare(
        `SELECT id, workspace_id, mem_key, value, source_ref, recorded_at, conflict, conflicting_values_json
         FROM memory_entries
         WHERE workspace_id = ?
         ORDER BY recorded_at ASC, mem_key ASC`,
      )
      .all(workspaceId) as Array<{
      id: string;
      workspace_id: string;
      mem_key: string;
      value: string;
      source_ref: string;
      recorded_at: string;
      conflict: number;
      conflicting_values_json: string;
    }>;
    return rows.map((row) => ({
      id: row.id,
      workspaceId: row.workspace_id,
      key: row.mem_key,
      value: row.value,
      sourceRef: row.source_ref,
      recordedAt: row.recorded_at,
      conflict: row.conflict === 1,
      conflictingValues: JSON.parse(row.conflicting_values_json) as string[],
    }));
  }
}

interface GoalRow {
  id: string;
  workspace_id: string;
  title: string;
  kind: "outcome" | "ongoing";
  state: "active" | "paused" | "completed" | "archived";
  domain: string | null;
  description: string | null;
  rules_json: string;
  done_when_json: string;
  created_at: string;
  updated_at: string;
  revision: number;
}

function mapGoalRow(row: GoalRow): GoalRecord {
  return {
    goalId: row.id,
    workspaceId: row.workspace_id,
    title: row.title,
    kind: row.kind,
    state: row.state,
    domain: row.domain,
    description: row.description,
    rules: JSON.parse(row.rules_json) as string[],
    doneWhen: JSON.parse(row.done_when_json) as string[],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    revision: row.revision,
  };
}

interface GoalTaskRow {
  id: string;
  workspace_id: string;
  goal_id: string;
  worker: "human" | "agent";
  state: "open" | "in_progress" | "awaiting_confirmation" | "done" | "cancelled";
  title: string;
  description: string | null;
  done_when_json: string;
  blocked_by_json: string;
  check_at: string | null;
  due_at: string | null;
  confirmation_summary: string | null;
  created_at: string;
  updated_at: string;
  revision: number;
}

function mapGoalTaskRow(row: GoalTaskRow): GoalTaskRecord {
  return {
    taskId: row.id,
    workspaceId: row.workspace_id,
    goalId: row.goal_id,
    worker: row.worker,
    state: row.state,
    title: row.title,
    ...(row.description ? { description: row.description } : {}),
    doneWhen: JSON.parse(row.done_when_json) as string[],
    blockedBy: JSON.parse(row.blocked_by_json) as string[],
    checkAt: row.check_at,
    dueAt: row.due_at,
    confirmationSummary: row.confirmation_summary,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    revision: row.revision,
  };
}

interface RoutineRow {
  id: string;
  workspace_id: string;
  goal_id: string | null;
  name: string;
  interval_seconds: number;
  prompt: string;
  enabled: number;
  last_run_at: string | null;
  next_run_at: string;
  created_at: string;
  updated_at: string;
}

function mapRoutineRow(row: RoutineRow): RoutineRecord {
  return {
    routineId: row.id,
    workspaceId: row.workspace_id,
    goalId: row.goal_id,
    name: row.name,
    intervalSeconds: row.interval_seconds,
    prompt: row.prompt,
    enabled: row.enabled === 1,
    lastRunAt: row.last_run_at,
    nextRunAt: row.next_run_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
