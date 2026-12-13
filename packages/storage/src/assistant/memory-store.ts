import type { DatabaseSync } from "node:sqlite";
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

export class MemoryStore {
  constructor(private readonly db: DatabaseSync) {}

  upsert(entry: StoredMemoryEntryRecord): void {
    this.db
      .prepare(
        `INSERT INTO memory_entries (
          id, workspace_id, mem_key, value, source_ref,
          recorded_at, conflict, conflicting_values_json
        ) VALUES (
          :id, :workspaceId, :key, :value, :sourceRef,
          :recordedAt, :conflict, :conflictingValuesJson
        )
        ON CONFLICT(workspace_id, mem_key) DO UPDATE SET
          value = excluded.value,
          source_ref = excluded.source_ref,
          recorded_at = excluded.recorded_at,
          conflict = excluded.conflict,
          conflicting_values_json = excluded.conflicting_values_json`,
      )
      .run({
        id: entry.id,
        workspaceId: entry.workspaceId,
        key: entry.key,
        value: entry.value,
        sourceRef: entry.sourceRef,
        recordedAt: entry.recordedAt,
        conflict: entry.conflict ? 1 : 0,
        conflictingValuesJson: JSON.stringify(entry.conflictingValues),
      });
  }

  list(workspaceId: string): StoredMemoryEntryRecord[] {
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
