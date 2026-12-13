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

export class GoalStore {
  constructor(private readonly db: DatabaseSync) {}

  insert(goal: GoalRecord): void {
    this.db
      .prepare(
        `INSERT INTO goals (
          id, workspace_id, title, kind, state,
          domain, description, rules_json, done_when_json, created_at,
          updated_at, revision
        ) VALUES (
          :goalId, :workspaceId, :title, :kind, :state,
          :domain, :description, :rulesJson, :doneWhenJson, :createdAt,
          :updatedAt, :revision
        )`,
      )
      .run({
        goalId: goal.goalId,
        workspaceId: goal.workspaceId,
        title: goal.title,
        kind: goal.kind,
        state: goal.state,
        domain: goal.domain,
        description: goal.description,
        rulesJson: JSON.stringify(goal.rules),
        doneWhenJson: JSON.stringify(goal.doneWhen),
        createdAt: goal.createdAt,
        updatedAt: goal.updatedAt,
        revision: goal.revision,
      });
  }

  get(goalId: string): GoalRecord | null {
    const row = this.db.prepare("SELECT * FROM goals WHERE id = ?").get(goalId) as
      | GoalRow
      | undefined;
    return row ? mapGoalRow(row) : null;
  }

  list(workspaceId: string): GoalRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM goals WHERE workspace_id = ? ORDER BY created_at ASC, id ASC")
      .all(workspaceId) as unknown as GoalRow[];
    return rows.map(mapGoalRow);
  }

  update(goal: GoalRecord): void {
    this.db
      .prepare(
        `UPDATE goals
         SET title = :title, kind = :kind, state = :state, domain = :domain, description = :description,
             rules_json = :rulesJson, done_when_json = :doneWhenJson, updated_at = :updatedAt, revision = :revision
         WHERE id = :goalId`,
      )
      .run({
        title: goal.title,
        kind: goal.kind,
        state: goal.state,
        domain: goal.domain,
        description: goal.description,
        rulesJson: JSON.stringify(goal.rules),
        doneWhenJson: JSON.stringify(goal.doneWhen),
        updatedAt: goal.updatedAt,
        revision: goal.revision,
        goalId: goal.goalId,
      });
  }

  insertTask(task: GoalTaskRecord): void {
    this.db
      .prepare(
        `INSERT INTO goal_tasks (
          id, workspace_id, goal_id, worker, state,
          title, description, done_when_json, blocked_by_json, check_at,
          due_at, confirmation_summary, created_at, updated_at, revision
        ) VALUES (
          :taskId, :workspaceId, :goalId, :worker, :state,
          :title, :description, :doneWhenJson, :blockedByJson, :checkAt,
          :dueAt, :confirmationSummary, :createdAt, :updatedAt, :revision
        )`,
      )
      .run({
        taskId: task.taskId,
        workspaceId: task.workspaceId,
        goalId: task.goalId,
        worker: task.worker,
        state: task.state,
        title: task.title,
        description: task.description ?? null,
        doneWhenJson: JSON.stringify(task.doneWhen),
        blockedByJson: JSON.stringify(task.blockedBy),
        checkAt: task.checkAt,
        dueAt: task.dueAt,
        confirmationSummary: task.confirmationSummary ?? null,
        createdAt: task.createdAt,
        updatedAt: task.updatedAt,
        revision: task.revision,
      });
  }

  listTasks(goalId: string): GoalTaskRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM goal_tasks WHERE goal_id = ? ORDER BY created_at ASC, id ASC")
      .all(goalId) as unknown as GoalTaskRow[];
    return rows.map(mapGoalTaskRow);
  }

  updateTask(task: GoalTaskRecord): void {
    this.db
      .prepare(
        `UPDATE goal_tasks
         SET worker = :worker, state = :state, title = :title, description = :description, done_when_json = :doneWhenJson,
             blocked_by_json = :blockedByJson, check_at = :checkAt, due_at = :dueAt, confirmation_summary = :confirmationSummary,
             updated_at = :updatedAt, revision = :revision
         WHERE id = :taskId`,
      )
      .run({
        worker: task.worker,
        state: task.state,
        title: task.title,
        description: task.description ?? null,
        doneWhenJson: JSON.stringify(task.doneWhen),
        blockedByJson: JSON.stringify(task.blockedBy),
        checkAt: task.checkAt,
        dueAt: task.dueAt,
        confirmationSummary: task.confirmationSummary ?? null,
        updatedAt: task.updatedAt,
        revision: task.revision,
        taskId: task.taskId,
      });
  }

  insertProgress(entry: GoalProgressRecord): void {
    this.db
      .prepare(
        `INSERT INTO goal_progress (id, workspace_id, goal_id, recorded_at, summary, content)
         VALUES (:progressId, :workspaceId, :goalId, :recordedAt, :summary, :content)`,
      )
      .run({
        progressId: entry.progressId,
        workspaceId: entry.workspaceId,
        goalId: entry.goalId,
        recordedAt: entry.recordedAt,
        summary: entry.summary,
        content: entry.content ?? null,
      });
  }

  listProgress(goalId: string, limit = 50): GoalProgressRecord[] {
    const rows = this.db
      .prepare(
        `SELECT id, workspace_id, goal_id, recorded_at, summary, content
         FROM goal_progress
         WHERE goal_id = :goalId
         ORDER BY recorded_at DESC, rowid DESC
         LIMIT :limit`,
      )
      .all({ goalId, limit }) as Array<{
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
