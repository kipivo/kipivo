import type { SqliteStorage } from "./sqlite-storage.js";

// Expose repository operations used by each domain. In particular the read
// side of a run must never give a Daemon service access to updateState().
type RunQueries = {
  readonly runs: Pick<SqliteStorage["runs"], "get" | "list">;
};

export type ContextStorageSlice = Pick<
  SqliteStorage,
  "assistant" | "botJobs" | "botLibrary" | "bots"
> & {
  readonly goals: Pick<SqliteStorage["goals"], "list" | "listTasks" | "listProgress">;
};

export type BotStorageSlice = ContextStorageSlice &
  RunQueries &
  Pick<
    SqliteStorage,
    "botAutomations" | "botKnowledge" | "botMcp" | "botPlans" | "botStudio" | "runInTransaction"
  > & {
    readonly runs: Pick<SqliteStorage["runs"], "listByStatuses">;
    readonly goals: Pick<SqliteStorage["goals"], "get" | "insert" | "insertProgress" | "update">;
    readonly receipts: Pick<SqliteStorage["receipts"], "get">;
    readonly projects: Pick<SqliteStorage["projects"], "get">;
    readonly approvals: Pick<SqliteStorage["approvals"], "list">;
    readonly artifacts: Pick<SqliteStorage["artifacts"], "list">;
    readonly checkpoints: Pick<SqliteStorage["checkpoints"], "list">;
  };

export type AssistantStorageSlice = ContextStorageSlice &
  RunQueries &
  Pick<SqliteStorage, "botAutomations" | "botPlans" | "botStudio" | "runInTransaction"> & {
    readonly goals: Pick<SqliteStorage["goals"], "get" | "insertProgress" | "updateTask">;
    readonly tasks: Pick<SqliteStorage["tasks"], "get">;
    readonly approvals: Pick<SqliteStorage["approvals"], "list">;
    readonly checkpoints: Pick<SqliteStorage["checkpoints"], "list">;
  };

export type ProactiveStorageSlice = Pick<
  SqliteStorage,
  "memory" | "routines" | "runInTransaction"
> & {
  readonly bots: Pick<SqliteStorage["bots"], "forWorkspace">;
  readonly botJobs: Pick<SqliteStorage["botJobs"], "get">;
  readonly goals: Omit<SqliteStorage["goals"], "updateTask">;
};
