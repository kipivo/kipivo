import type { DatabaseSync } from "node:sqlite";
import type {
  OutboxRecord,
  EnqueueOutboxInput,
  MarkOutboxStatusInput,
} from "@kipivo/protocol/domain";
export interface ConfirmReceiptsInput {
  keys: readonly string[];
  at: string;
}

export class OutboxStore {
  constructor(
    private readonly db: DatabaseSync,
    private readonly transaction: (fn: () => void) => void,
  ) {}

  enqueue({ dedupeKey, kind, payload, nowIso }: EnqueueOutboxInput): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO outbox (dedupe_key, kind, payload_json, status, attempts, created_at, updated_at)
         VALUES (:dedupeKey, :kind, :payloadJson, 'pending', 0, :nowIso, :nowIso)`,
      )
      .run({ dedupeKey, kind, payloadJson: JSON.stringify(payload), nowIso });
  }

  listPending(limit = 50): OutboxRecord[] {
    const rows = this.db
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

  markStatus({ id, status, nowIso }: MarkOutboxStatusInput): void {
    this.db
      .prepare(
        "UPDATE outbox SET status = :status, attempts = attempts + (status='pending'), updated_at = :nowIso WHERE id = :id",
      )
      .run({ status, nowIso, id });
  }

  confirmReceipts({ keys, at }: ConfirmReceiptsInput) {
    if (!keys.length) return;
    this.transaction(() => {
      const confirm = this.db.prepare(
        "UPDATE outbox SET status='acked', updated_at=:at WHERE status='dispatched' AND dedupe_key=:key",
      );
      for (const key of keys) confirm.run({ at, key });
    });
  }
}
