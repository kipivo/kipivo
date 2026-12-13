import type { WorkspaceEntityType, WorkspaceEvent } from "@kipivo/protocol/client";

const all = ["projects", "runs", "checkpoints", "goals", "memory", "approvals"] as const;
export type WorkspaceSlice = (typeof all)[number];
const affected: Record<WorkspaceEntityType, readonly WorkspaceSlice[]> = {
  workspace: all,
  project: ["projects"],
  task: ["runs"],
  run: ["runs"],
  approval: ["approvals", "runs"],
  checkpoint: ["checkpoints", "runs"],
  artifact: [],
  pty: [],
  review_comment: ["runs"],
};

type Options<T> = {
  read: (id: string, slices: ReadonlySet<WorkspaceSlice>) => Promise<T>;
  apply: (id: string, patch: T) => void;
  cursor: (id: string) => number;
  commit: (id: string, seq: number) => void;
  onFailure: () => void;
  batchMs?: number;
  retryMs?: number;
};

function scope(id: string, seq: number) {
  return {
    id,
    seq,
    committed: seq,
    dirty: new Set<WorkspaceSlice>(),
    running: false,
    timer: undefined as ReturnType<typeof setTimeout> | undefined,
    waiters: [] as { resolve: () => void; reject: (err: unknown) => void }[],
  };
}

// Events identify the projections to read. Only a successfully published batch
// may move the durable cursor. A new scope invalidates even A -> B -> A reads.
export function createWorkspaceSync<T>(options: Options<T>) {
  let active: ReturnType<typeof scope> | undefined;
  function reset() {
    if (active) {
      clearTimeout(active.timer);
      for (const w of active.waiters) w.resolve();
      active = undefined;
    }
  }
  function select(id: string) {
    reset();
    active = scope(id, options.cursor(id));
  }
  function schedule(s: ReturnType<typeof scope>, delay = options.batchMs ?? 60) {
    if (s.running || s.timer !== undefined) return;
    s.timer = setTimeout(() => void drain(s), delay);
  }
  async function drain(s: ReturnType<typeof scope>) {
    if (active !== s || s.running) return;
    clearTimeout(s.timer);
    s.timer = undefined;
    const { seq, dirty, waiters } = s;
    s.dirty = new Set();
    s.waiters = [];
    s.running = true;
    let retry = false;
    try {
      const patch = dirty.size ? await options.read(s.id, dirty) : undefined;
      if (active === s) {
        if (patch !== undefined) options.apply(s.id, patch);
        if (seq > s.committed) {
          options.commit(s.id, seq);
          s.committed = seq;
        }
      }
      for (const w of waiters) w.resolve();
    } catch (error) {
      if (active === s) {
        for (const slice of dirty) s.dirty.add(slice);
        retry = true;
        options.onFailure();
      }
      for (const w of waiters) {
        if (active === s) w.reject(error);
        else w.resolve();
      }
    } finally {
      s.running = false;
      if (active === s && (s.dirty.size || s.seq > s.committed)) {
        schedule(s, s.waiters.length ? 0 : retry ? (options.retryMs ?? 2000) : undefined);
      }
    }
  }
  function refresh(id: string) {
    const s = active;
    if (!s || s.id !== id) return Promise.resolve();
    all.forEach((slice) => s.dirty.add(slice));
    const done = new Promise<void>((resolve, reject) => s.waiters.push({ resolve, reject }));
    void drain(s);
    return done;
  }
  function receive(event: WorkspaceEvent) {
    const s = active;
    if (!s || event.workspaceId !== s.id || event.workspaceSeq <= s.seq) return false;
    const keys = event.workspaceSeq === s.seq + 1 ? (affected[event.entityType] ?? all) : all;
    s.seq = event.workspaceSeq;
    keys.forEach((slice) => s.dirty.add(slice));
    schedule(s);
    return true;
  }
  function ready(id: string, lastSeq: number, reconnected: boolean) {
    const s = active;
    if (!s || s.id !== id || (!reconnected && lastSeq <= s.seq)) return;
    s.seq = Math.max(s.seq, lastSeq);
    all.forEach((slice) => s.dirty.add(slice));
    schedule(s);
  }
  return { select, reset, refresh, receive, ready, cursor: options.cursor };
}
