import type { DatabaseSync } from "node:sqlite";
import type { WorkspaceEventKey, WorkspaceEventQuery } from "@kipivo/protocol/domain";
import type { WorkspaceEntityType, WorkspaceEvent } from "@kipivo/protocol/client";

export class EventStore {
  constructor(private readonly db: DatabaseSync) {}

  has({ workspaceId, eventId, entityId }: WorkspaceEventKey) {
    return (
      this.db
        .prepare(
          "SELECT 1 FROM workspace_events WHERE workspace_id=:workspaceId AND event_id=:eventId AND entity_id=:entityId",
        )
        .get({ workspaceId, eventId, entityId }) !== undefined
    );
  }

  append(event: Omit<WorkspaceEvent, "workspaceSeq">): WorkspaceEvent {
    this.db
      .prepare(
        `INSERT INTO workspace_seq_counters (workspace_id, last_seq) VALUES (?, 1)
         ON CONFLICT(workspace_id) DO UPDATE SET last_seq = last_seq + 1`,
      )
      .run(event.workspaceId);

    const counter = this.db
      .prepare("SELECT last_seq FROM workspace_seq_counters WHERE workspace_id = ?")
      .get(event.workspaceId) as { last_seq: number };

    const workspaceSeq = counter.last_seq;
    const row = { ...event, workspaceSeq };
    this.#insert(row);
    return row;
  }

  listAfter({ workspaceId, afterSeq, limit = 200 }: WorkspaceEventQuery): WorkspaceEvent[] {
    const rows = this.db
      .prepare(
        `SELECT event_id, workspace_id, workspace_seq, at, entity_type, entity_id, kind, version, payload_json
         FROM workspace_events
         WHERE workspace_id = :workspaceId AND workspace_seq > :afterSeq
         ORDER BY workspace_seq ASC
         LIMIT :limit`,
      )
      .all({ workspaceId, afterSeq, limit }) as Array<{
      event_id: string;
      workspace_id: string;
      workspace_seq: number;
      at: string;
      entity_type: WorkspaceEntityType;
      entity_id: string;
      kind: string;
      version: number;
      payload_json: string;
    }>;

    return rows.map((row) => ({
      eventId: row.event_id,
      workspaceId: row.workspace_id,
      workspaceSeq: row.workspace_seq,
      at: row.at,
      entityType: row.entity_type,
      entityId: row.entity_id,
      kind: row.kind,
      version: row.version,
      payload: JSON.parse(row.payload_json) as unknown,
    }));
  }

  list(workspaceId: string): WorkspaceEvent[] {
    return this.listAfter({ workspaceId, afterSeq: 0, limit: -1 });
  }

  #insert(event: WorkspaceEvent) {
    this.db
      .prepare(
        `INSERT INTO workspace_events (
          event_id, workspace_id, workspace_seq, at, entity_type,
          entity_id, kind, version, payload_json
        ) VALUES (
          :eventId, :workspaceId, :workspaceSeq, :at, :entityType,
          :entityId, :kind, :version, :payloadJson
        )`,
      )
      .run({
        eventId: event.eventId,
        workspaceId: event.workspaceId,
        workspaceSeq: event.workspaceSeq,
        at: event.at,
        entityType: event.entityType,
        entityId: event.entityId,
        kind: event.kind,
        version: event.version,
        payloadJson: JSON.stringify(event.payload),
      });
  }

  restore(event: WorkspaceEvent): void {
    this.#insert(event);
    this.db
      .prepare(
        `INSERT INTO workspace_seq_counters (workspace_id, last_seq) VALUES (:workspaceId, :workspaceSeq)
         ON CONFLICT(workspace_id) DO UPDATE SET last_seq = MAX(last_seq, excluded.last_seq)`,
      )
      .run({ workspaceId: event.workspaceId, workspaceSeq: event.workspaceSeq });
  }
}
