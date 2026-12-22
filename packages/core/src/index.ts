import {
  maxAnswer,
  maxTasks,
  type Action,
  type Response,
  type Task,
  type Submission,
} from "@kipivo/protocol/tasks";
import { feed } from "./feed.js";
import type { Job, Outcome, TaskPorts, TaskStore } from "./ports/tasks.js";

export type { Job, Outcome, TaskPorts, TaskStore } from "./ports/tasks.js";

type Active = { job: Job; abort: () => void };
const ok = { type: "ok" } as const;

export function canStop(store: TaskStore, owner: string) {
  return store.pending().every((job) => job.owner === owner);
}

export function createQueue(ports: TaskPorts) {
  const { store, clock } = ports;
  const updates = feed(ports.epoch, store);
  let active: Active | undefined;
  let unschedule: (() => void) | undefined;
  let closed = false;

  function save(job: Job) {
    store.save(job);
    updates.publish(job.owner, { id: job.task.id, task: job.task });
  }

  function update(job: Job, patch: Partial<Task>, answer: string | null = null): Job {
    const next = { ...job, answer, task: { ...job.task, ...patch, updatedAt: clock.now() } };
    save(next);
    return next;
  }

  function finish(run: Active, result: Outcome) {
    // A cancel or shutdown may already have committed a different terminal state.
    if (active !== run) return;
    active = undefined;
    if ("answer" in result && result.answer.length <= maxAnswer && result.answer.trim())
      update(run.job, { status: "completed", activity: null }, result.answer);
    else
      update(run.job, {
        status: "failed",
        activity: null,
        error: "error" in result ? result.error : "limit",
      });
  }

  function pump() {
    unschedule?.();
    unschedule = undefined;
    if (closed || active) return;
    const next = store.pending()[0];
    if (!next) return;
    const delay = (next.task.dueAt ?? 0) - clock.now();
    if (delay > 0) {
      unschedule = clock.schedule(Math.min(delay, 2_147_483_647), pump);
      return;
    }
    // Never issue a request until its running state is durable.
    const job = update(next, { status: "running", activity: "working" });
    const run: Active = { job, abort: () => {} };
    active = run;
    const execution = ports.run(job, (activity) => {
      if (active === run && run.job.task.activity !== activity) {
        try {
          run.job = update(run.job, { activity });
        } catch {
          ports.fatal();
        }
      }
    });
    run.abort = execution.abort;
    void execution.result
      .then(
        (value) => finish(run, value),
        () => finish(run, { error: "request" }),
      )
      .then(pump)
      .catch(ports.fatal);
  }

  function interrupt(status: "interrupted" | "canceled") {
    if (!active) return;
    const run = active;
    update(run.job, { status, activity: null });
    active = undefined;
    run.abort();
  }

  async function submit(owner: string, input: Submission): Promise<Response> {
    const existing = store.find(owner, input.id);
    if (existing) {
      if (
        existing !== "removed" &&
        existing.provider === input.provider &&
        existing.root === input.project &&
        existing.goal === input.goal &&
        existing.task.title === input.title &&
        existing.task.dueAt === input.dueAt
      )
        return ok;
      return { type: "error", reason: "conflict" };
    }
    if (input.dueAt !== null && input.dueAt <= clock.now())
      return { type: "error", reason: "invalid" };
    if (store.list(owner).length >= maxTasks) return { type: "error", reason: "full" };
    const prepared = await ports.prepare(input);
    if ("error" in prepared) return { type: "error", reason: prepared.error };
    if (closed) return { type: "error", reason: "unavailable" };
    // The host serializes requests. Recheck the id and task cap after asynchronous validation too.
    if (store.find(owner, input.id)) return { type: "error", reason: "conflict" };
    if (store.list(owner).length >= maxTasks) return { type: "error", reason: "full" };
    const now = clock.now();
    save({
      owner,
      root: input.project,
      provider: input.provider,
      identity: prepared.identity,
      goal: input.goal,
      answer: null,
      task: {
        id: input.id,
        title: input.title,
        model: prepared.model,
        project: prepared.project,
        createdAt: now,
        updatedAt: now,
        dueAt: input.dueAt,
        attempt: 1,
        status: "queued",
        error: null,
        activity: null,
      },
    });
    pump();
    return ok;
  }

  function shutdown() {
    if (closed) return;
    closed = true;
    unschedule?.();
    interrupt("interrupted");
  }

  async function dispatch(owner: string, action: Action): Promise<Response> {
    if (closed) return { type: "error", reason: "unavailable" };
    switch (action.type) {
      case "start":
        return ok;
      case "stop":
        if (!canStop(store, owner)) return { type: "error", reason: "busy" };
        shutdown();
        return ok;
      case "sync":
        return updates.sync(owner, action.cursor);
      case "submit":
        return submit(owner, action);
    }
    const job = store.find(owner, action.id);
    if (!job || job === "removed") return { type: "error", reason: "missing" };
    const { task } = job;
    if (action.type === "get") return { type: "detail", task, answer: job.answer, goal: job.goal };
    if (task.attempt !== action.attempt) return { type: "error", reason: "conflict" };
    if (action.type === "cancel" && (task.status === "queued" || task.status === "running")) {
      if (task.status === "running") interrupt("canceled");
      else update(job, { status: "canceled" });
    } else if (
      action.type === "retry" &&
      (task.status === "interrupted" || task.status === "failed")
    ) {
      update(job, { status: "queued", error: null, attempt: task.attempt + 1, dueAt: null });
    } else if (action.type === "remove" && task.status !== "running" && task.status !== "queued") {
      store.remove(owner, task.id);
      updates.publish(owner, { id: task.id, task: null });
    } else return { type: "error", reason: "conflict" };
    pump();
    return ok;
  }

  // The store is exclusively owned before recovery. Replaying a running request
  // could charge twice even for a read-only project.
  for (const job of store.pending()) {
    if (job.task.status === "running") update(job, { status: "interrupted", activity: null });
  }
  pump();
  return { dispatch, shutdown };
}
