import type { DatabaseSync } from "node:sqlite";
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

export interface MarkRoutineTriggeredInput {
  routineId: string;
  expectedAt: string;
  lastRunAt: string;
  nextRunAt: string;
}

export class RoutineStore {
  constructor(private readonly db: DatabaseSync) {}

  insert(routine: RoutineRecord): void {
    this.db
      .prepare(
        `INSERT INTO routines (
          id, workspace_id, goal_id, name, interval_seconds,
          prompt, enabled, last_run_at, next_run_at, created_at,
          updated_at
        ) VALUES (
          :routineId, :workspaceId, :goalId, :name, :intervalSeconds,
          :prompt, :enabled, :lastRunAt, :nextRunAt, :createdAt,
          :updatedAt
        )`,
      )
      .run({
        routineId: routine.routineId,
        workspaceId: routine.workspaceId,
        goalId: routine.goalId,
        name: routine.name,
        intervalSeconds: routine.intervalSeconds,
        prompt: routine.prompt,
        enabled: routine.enabled ? 1 : 0,
        lastRunAt: routine.lastRunAt,
        nextRunAt: routine.nextRunAt,
        createdAt: routine.createdAt,
        updatedAt: routine.updatedAt,
      });
  }

  list(workspaceId: string): RoutineRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM routines WHERE workspace_id = ? ORDER BY created_at ASC, id ASC")
      .all(workspaceId) as unknown as RoutineRow[];
    return rows.map(mapRoutineRow);
  }

  listDue(nowIso: string): RoutineRecord[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM routines WHERE enabled = 1 AND next_run_at <= ? ORDER BY next_run_at ASC",
      )
      .all(nowIso) as unknown as RoutineRow[];
    return rows.map(mapRoutineRow);
  }

  markTriggered({
    routineId,
    expectedAt,
    lastRunAt,
    nextRunAt,
  }: MarkRoutineTriggeredInput): boolean {
    const result = this.db
      .prepare(
        "UPDATE routines SET last_run_at = :lastRunAt, next_run_at = :nextRunAt, updated_at = :lastRunAt WHERE id = :routineId AND enabled = 1 AND next_run_at = :expectedAt",
      )
      .run({ lastRunAt, nextRunAt, routineId, expectedAt });
    return result.changes === 1;
  }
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
