import type { DatabaseSync } from "node:sqlite";
import type { WorkspaceEntityType, WorkspaceEvent } from "@kipivo/protocol/client";
export interface CommandReceiptRecord {
  commandId: string;
  workspaceId: string;
  deviceId: string;
  nonce: string;
  commandType: string;
  resultJson: string;
  createdAt: string;
}

export interface OutboxRecord {
  id: number;
  dedupeKey: string;
  kind: string;
  payloadJson: string;
  status: "pending" | "dispatched" | "acked" | "failed";
  attempts: number;
  createdAt: string;
  updatedAt: string;
}

export class ExecutionLedger {
  readonly #db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.#db = db;
  }
  // --- Idempotency Receipts, Workspace Events & Outbox ---

  getCommandReceipt(commandId: string): CommandReceiptRecord | null {
    const row = this.#db
      .prepare(
        "SELECT command_id, workspace_id, device_id, nonce, command_type, result_json, created_at FROM command_receipts WHERE command_id = ?",
      )
      .get(commandId) as
      | {
          command_id: string;
          workspace_id: string;
          device_id: string;
          nonce: string;
          command_type: string;
          result_json: string;
          created_at: string;
        }
      | undefined;
    if (!row) return null;
    return {
      commandId: row.command_id,
      workspaceId: row.workspace_id,
      deviceId: row.device_id,
      nonce: row.nonce,
      commandType: row.command_type,
      resultJson: row.result_json,
      createdAt: row.created_at,
    };
  }

  hasDeviceNonce(deviceId: string, nonce: string): boolean {
    const row = this.#db
      .prepare("SELECT 1 FROM command_receipts WHERE device_id = ? AND nonce = ?")
      .get(deviceId, nonce);
    return row !== undefined;
  }

  insertCommandReceipt(receipt: CommandReceiptRecord): void {
    this.#db
      .prepare(
        "INSERT INTO command_receipts (command_id, workspace_id, device_id, nonce, command_type, result_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        receipt.commandId,
        receipt.workspaceId,
        receipt.deviceId,
        receipt.nonce,
        receipt.commandType,
        receipt.resultJson,
        receipt.createdAt,
      );
  }

  appendWorkspaceEvent(event: Omit<WorkspaceEvent, "workspaceSeq">): WorkspaceEvent {
    this.#db
      .prepare(
        `INSERT INTO workspace_seq_counters (workspace_id, last_seq) VALUES (?, 1)
         ON CONFLICT(workspace_id) DO UPDATE SET last_seq = last_seq + 1`,
      )
      .run(event.workspaceId);

    const counter = this.#db
      .prepare("SELECT last_seq FROM workspace_seq_counters WHERE workspace_id = ?")
      .get(event.workspaceId) as { last_seq: number };

    const workspaceSeq = counter.last_seq;
    this.#db
      .prepare(
        `INSERT INTO workspace_events (
          event_id, workspace_id, workspace_seq, at, entity_type, entity_id, kind, version, payload_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        event.eventId,
        event.workspaceId,
        workspaceSeq,
        event.at,
        event.entityType,
        event.entityId,
        event.kind,
        event.version,
        JSON.stringify(event.payload),
      );

    return { ...event, workspaceSeq };
  }

  listWorkspaceEventsAfter(workspaceId: string, afterSeq: number, limit = 200): WorkspaceEvent[] {
    const rows = this.#db
      .prepare(
        `SELECT event_id, workspace_id, workspace_seq, at, entity_type, entity_id, kind, version, payload_json
         FROM workspace_events
         WHERE workspace_id = ? AND workspace_seq > ?
         ORDER BY workspace_seq ASC
         LIMIT ?`,
      )
      .all(workspaceId, afterSeq, limit) as Array<{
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

  enqueueOutbox(dedupeKey: string, kind: string, payload: unknown, nowIso: string): void {
    this.#db
      .prepare(
        `INSERT OR IGNORE INTO outbox (dedupe_key, kind, payload_json, status, attempts, created_at, updated_at)
         VALUES (?, ?, ?, 'pending', 0, ?, ?)`,
      )
      .run(dedupeKey, kind, JSON.stringify(payload), nowIso, nowIso);
  }

  listPendingOutbox(limit = 50): OutboxRecord[] {
    const rows = this.#db
      .prepare(
        `SELECT id, dedupe_key, kind, payload_json, status, attempts, created_at, updated_at
         FROM outbox
         WHERE status = 'pending'
         ORDER BY id ASC
         LIMIT ?`,
      )
      .all(limit) as Array<{
      id: number;
      dedupe_key: string;
      kind: string;
      payload_json: string;
      status: OutboxRecord["status"];
      attempts: number;
      created_at: string;
      updated_at: string;
    }>;
    return rows.map((row) => ({
      id: row.id,
      dedupeKey: row.dedupe_key,
      kind: row.kind,
      payloadJson: row.payload_json,
      status: row.status,
      attempts: row.attempts,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  }

  confirmReceipts(keys: string[], at: string) {
    const confirm = this.#db.prepare(
      "UPDATE outbox SET status='acked', updated_at=? WHERE status='dispatched' AND dedupe_key=?",
    );
    for (const key of keys) confirm.run(at, key);
  }

  markOutboxStatus(id: number, status: OutboxRecord["status"], nowIso: string): void {
    this.#db
      .prepare(
        "UPDATE outbox SET status = ?, attempts = attempts + (status='pending'), updated_at = ? WHERE id = ?",
      )
      .run(status, nowIso, id);
  }
  hasWorkspaceEvent(workspaceId: string, eventId: string, entityId: string) {
    return (
      this.#db
        .prepare(
          "SELECT 1 FROM workspace_events WHERE workspace_id=? AND event_id=? AND entity_id=?",
        )
        .get(workspaceId, eventId, entityId) !== undefined
    );
  }

  listAllWorkspaceEvents(workspaceId: string): WorkspaceEvent[] {
    const rows = this.#db
      .prepare(
        `SELECT event_id, workspace_id, workspace_seq, at, entity_type, entity_id, kind, version, payload_json
         FROM workspace_events
         WHERE workspace_id = ?
         ORDER BY workspace_seq ASC`,
      )
      .all(workspaceId) as Array<{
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

  insertWorkspaceEventRaw(event: WorkspaceEvent): void {
    this.#db
      .prepare(
        `INSERT INTO workspace_events (
          event_id, workspace_id, workspace_seq, at, entity_type, entity_id, kind, version, payload_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        event.eventId,
        event.workspaceId,
        event.workspaceSeq,
        event.at,
        event.entityType,
        event.entityId,
        event.kind,
        event.version,
        JSON.stringify(event.payload),
      );

    this.#db
      .prepare(
        `INSERT INTO workspace_seq_counters (workspace_id, last_seq) VALUES (?, ?)
         ON CONFLICT(workspace_id) DO UPDATE SET last_seq = MAX(last_seq, excluded.last_seq)`,
      )
      .run(event.workspaceId, event.workspaceSeq);
  }
}
