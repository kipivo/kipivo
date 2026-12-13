import type { WorkspaceEvent } from "@kipivo/protocol/client";
import type {
  Approval,
  Checkpoint,
  CommandReceiptRecord,
  OutboxRecord,
  Project,
  PtySession,
  ReviewComment,
  Run,
  Task,
  Workspace,
} from "@kipivo/protocol/domain";
import type { StoragePort } from "../ports/storage.js";

function records<T extends { id: string }>(rows: Map<string, T>) {
  return {
    insert(row: T) {
      rows.set(row.id, row);
    },
    get(id: string) {
      return rows.get(id) ?? null;
    },
  };
}

export class InMemoryStorage implements StoragePort {
  readonly #workspaceRows = new Map<string, Workspace>();
  readonly #projectRows = new Map<string, Project>();
  readonly taskRows = new Map<string, Task>();
  readonly runRows = new Map<string, Run>();
  readonly approvalRows = new Map<string, Approval>();
  readonly #ptyRows = new Map<string, PtySession>();
  readonly #reviewRows = new Map<string, ReviewComment>();
  readonly #receiptRows = new Map<string, CommandReceiptRecord>();
  readonly #eventRows: WorkspaceEvent[] = [];
  readonly #outboxRows: OutboxRecord[] = [];

  runInTransaction<T>(fn: () => T): T {
    return fn();
  }

  readonly bots = { forWorkspace: () => undefined };
  readonly workspaces = {
    ...records(this.#workspaceRows),
    list: () => [...this.#workspaceRows.values()],
  };
  readonly projects = {
    ...records(this.#projectRows),
    list: (workspaceId: string) =>
      [...this.#projectRows.values()].filter((p) => p.workspaceId === workspaceId),
  };
  readonly tasks = records(this.taskRows);
  readonly runs: StoragePort["runs"] = {
    ...records(this.runRows),
    getByExecutionId: (id) => [...this.runRows.values()].find((r) => r.executionId === id) ?? null,
    listByStatuses: (statuses) =>
      [...this.runRows.values()].filter((r) => statuses.includes(r.status)),
    updateState: ({ id, expectedVersion, patch }) => {
      const row = this.runRows.get(id);
      if (!row || row.version !== expectedVersion) return null;
      const updated = { ...row, ...patch, version: row.version + 1 };
      this.runRows.set(id, updated);
      return updated;
    },
  };
  readonly approvals: StoragePort["approvals"] = {
    ...records(this.approvalRows),
    list: (workspaceId) =>
      [...this.approvalRows.values()].filter((a) => a.workspaceId === workspaceId),
    resolve: ({ id, expectedVersion, status, resolvedAt }) => {
      const row = this.approvalRows.get(id);
      if (!row || row.version !== expectedVersion || row.status !== "pending") return null;
      const updated = { ...row, status, resolvedAt, version: row.version + 1 };
      this.approvalRows.set(id, updated);
      return updated;
    },
  };
  readonly checkpoints = records(new Map<string, Checkpoint>());
  readonly ptys: StoragePort["ptys"] = {
    ...records(this.#ptyRows),
    listActiveIds: () => [...this.#ptyRows.values()].filter((p) => p.active).map((p) => p.id),
    update: ({ id, patch }) => {
      const row = this.#ptyRows.get(id);
      if (row) this.#ptyRows.set(id, { ...row, ...patch });
    },
  };
  readonly reviews: StoragePort["reviews"] = {
    ...records(this.#reviewRows),
    list: (runId) => [...this.#reviewRows.values()].filter((r) => r.runId === runId),
    resolve: ({ id, expectedVersion, resolvedAt }) => {
      const row = this.#reviewRows.get(id);
      if (!row || row.version !== expectedVersion || row.status !== "open") return null;
      const updated: ReviewComment = {
        ...row,
        status: "resolved",
        resolvedAt,
        version: row.version + 1,
      };
      this.#reviewRows.set(id, updated);
      return updated;
    },
  };
  readonly receipts: StoragePort["receipts"] = {
    get: (id) => this.#receiptRows.get(id) ?? null,
    hasDeviceNonce: ({ deviceId, nonce }) =>
      [...this.#receiptRows.values()].some((r) => r.deviceId === deviceId && r.nonce === nonce),
    insert: (receipt) => {
      this.#receiptRows.set(receipt.commandId, receipt);
    },
  };
  readonly events: StoragePort["events"] = {
    has: ({ workspaceId, eventId, entityId }) =>
      this.#eventRows.some(
        (e) => e.workspaceId === workspaceId && e.eventId === eventId && e.entityId === entityId,
      ),
    append: (event) => {
      const workspaceSeq =
        this.#eventRows.filter((e) => e.workspaceId === event.workspaceId).length + 1;
      const row = { ...event, workspaceSeq };
      this.#eventRows.push(row);
      return row;
    },
    listAfter: ({ workspaceId, afterSeq, limit = 200 }) =>
      this.#eventRows
        .filter((e) => e.workspaceId === workspaceId && e.workspaceSeq > afterSeq)
        .slice(0, limit),
  };
  readonly outbox: StoragePort["outbox"] = {
    enqueue: ({ dedupeKey, kind, payload, nowIso }) => {
      if (this.#outboxRows.some((o) => o.dedupeKey === dedupeKey)) return;
      this.#outboxRows.push({
        id: this.#outboxRows.length + 1,
        dedupeKey,
        kind,
        payloadJson: JSON.stringify(payload),
        status: "pending",
        attempts: 0,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
    },
    listPending: (limit = 50) =>
      this.#outboxRows
        .filter((o) => o.status === "pending")
        .slice(0, limit < 0 ? undefined : limit),
    markStatus: ({ id, status, nowIso }) => {
      const item = this.#outboxRows.find((o) => o.id === id);
      if (!item) return;
      if (item.status === "pending") item.attempts++;
      item.status = status;
      item.updatedAt = nowIso;
    },
  };
}
