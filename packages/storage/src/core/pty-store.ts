import type { DatabaseSync } from "node:sqlite";
import type { PtyOwner, PtySession, UpdatePtySessionInput } from "@kipivo/protocol/domain";
export interface ProjectTerminalQuery {
  workspaceId: string;
  projectId: string;
}

export class PtyStore {
  constructor(private readonly db: DatabaseSync) {}

  insert(pty: PtySession): void {
    this.db
      .prepare(
        `INSERT INTO pty_sessions (
          id, workspace_id, run_id, owner, cols,
          rows, cwd, active, created_at
        ) VALUES (
          :id, :workspaceId, :runId, :owner, :cols,
          :rows, :cwd, :active, :createdAt
        )`,
      )
      .run({
        id: pty.id,
        workspaceId: pty.workspaceId,
        runId: pty.runId ?? null,
        owner: pty.owner,
        cols: pty.cols,
        rows: pty.rows,
        cwd: pty.cwd,
        active: pty.active ? 1 : 0,
        createdAt: pty.createdAt,
      });
  }

  get(id: string): PtySession | null {
    const row = this.db
      .prepare(
        "SELECT id, workspace_id, run_id, owner, cols, rows, cwd, active, created_at FROM pty_sessions WHERE id = ?",
      )
      .get(id) as
      | {
          id: string;
          workspace_id: string;
          run_id: string | null;
          owner: PtyOwner;
          cols: number;
          rows: number;
          cwd: string;
          active: number;
          created_at: string;
        }
      | undefined;
    if (!row) return null;
    return {
      id: row.id,
      workspaceId: row.workspace_id,
      ...(row.run_id ? { runId: row.run_id } : {}),
      owner: row.owner,
      cols: row.cols,
      rows: row.rows,
      cwd: row.cwd,
      active: row.active === 1,
      createdAt: row.created_at,
    };
  }

  listActiveIds() {
    return this.db
      .prepare("SELECT id FROM pty_sessions WHERE active=1")
      .all()
      .map((row) => String(row.id));
  }

  update({ id, patch }: UpdatePtySessionInput): void {
    this.db
      .prepare(
        `UPDATE pty_sessions
         SET cols = COALESCE(:cols, cols),
             rows = COALESCE(:rows, rows),
             active = COALESCE(:active, active)
         WHERE id = :id`,
      )
      .run({
        cols: patch.cols ?? null,
        rows: patch.rows ?? null,
        active: patch.active === undefined ? null : patch.active ? 1 : 0,
        id,
      });
  }

  listProjectTerminals({ workspaceId, projectId }: ProjectTerminalQuery) {
    return this.db
      .prepare(`SELECT t.id FROM pty_sessions t JOIN projects p ON p.workspace_id=t.workspace_id AND p.root_path=t.cwd
       WHERE p.id=:projectId AND t.workspace_id=:workspaceId AND t.active=1 AND t.owner='human' AND t.run_id IS NULL ORDER BY t.created_at DESC`)
      .all({ projectId, workspaceId })
      .map((row) => String(row.id));
  }
}
