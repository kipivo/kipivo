import { useEffect, useEffectEvent, useRef } from "react";
import {
  modelKey,
  selectModel,
  type ChatAccess,
  type ChatModel,
  type ModelSelection,
} from "../../lib/agent.js";
import type { Task, Thread } from "./library.js";
import type { Proposal } from "./proposals.js";
import { canResume, changeTask, nextTask } from "./task-queue.js";
import type { Draft } from "./use-draft.js";

export type Ticket = { selection: ModelSelection; access: ChatAccess; draft?: Draft };

export function useTaskScheduler(input: {
  current: Thread;
  reviews: Proposal[];
  models: ChatModel[];
  access: ChatAccess;
  busy: boolean;
  blocked: boolean;
  paused: boolean;
  detached: boolean;
  isGateBusy: () => boolean;
  editCurrent: (edit: (thread: Thread) => Thread) => void;
  pause: (paused: boolean) => void;
  onNotice: (notice: "tasks.scopeChanged" | "tasks.reviewOnly" | null) => void;
  onRun: (ticket: Ticket, task: Task) => Promise<void>;
}) {
  const {
    current,
    reviews,
    models,
    access,
    busy,
    blocked,
    paused,
    detached,
    isGateBusy,
    editCurrent,
    pause,
    onNotice,
    onRun,
  } = input;
  const tickets = useRef(new Map<string, Ticket>());

  function releaseTickets() {
    for (const task of current.tasks) tickets.current.delete(task.id);
  }

  function consumeTicket(id: string) {
    tickets.current.delete(id);
  }

  function blockTask(task: Task) {
    editCurrent((thread) => changeTask(thread, task.id, "blocked"));
    pause(true);
    onNotice("tasks.scopeChanged");
  }

  function enqueue(items: { task: Task; ticket: Ticket }[], priority = false) {
    if (!items.length || blocked || detached) return;
    for (const { task, ticket } of items) tickets.current.set(task.id, ticket);
    const planned = items.map((item) => item.task);
    const now = Date.now();
    editCurrent((thread) => ({
      ...thread,
      updated: now,
      tasks: priority ? [...planned, ...thread.tasks] : [...thread.tasks, ...planned],
    }));
    if (priority || !current.tasks.some((task) => task.status === "queued")) pause(false);
    onNotice(null);
  }

  function updateTask(task: Task, status: Task["status"]) {
    if (status === "queued") {
      const model = models.find((item) => modelKey(item) === task.model);
      if (!model || (task.temporary && !tickets.current.has(task.id))) {
        onNotice("tasks.scopeChanged");
        return;
      }
      const original = tickets.current.get(task.id);
      if (
        !canResume(task, access, original?.access) ||
        (model.kind === "acp" && task.role !== "message")
      ) {
        onNotice("tasks.reviewOnly");
        return;
      }
      tickets.current.set(task.id, {
        selection: original?.selection ?? selectModel(model),
        access,
        draft: original?.draft,
      });
      pause(false);
    } else if (status === "canceled") tickets.current.delete(task.id);
    editCurrent((thread) => changeTask(thread, task.id, status));
    onNotice(null);
  }

  useEffect(() => {
    for (const task of current.tasks) {
      if (task.status === "canceled") tickets.current.delete(task.id);
    }
  }, [current.tasks]);

  const queueReady = !busy && !blocked && !paused && !detached && !reviews.some((p) => !p.decision);
  const continueQueue = useEffectEvent(() => {
    if (!queueReady || isGateBusy()) return;
    const task = nextTask(current, Date.now());
    if (!task || (task.due && task.due > Date.now())) return;
    const ticket = tickets.current.get(task.id);
    if (!ticket) return blockTask(task);
    void onRun(ticket, task);
  });

  useEffect(() => {
    if (!queueReady) return;
    const task = nextTask(current, Date.now());
    if (!task) return;
    const due = task.due ?? 0;
    function schedule(): ReturnType<typeof setTimeout> {
      const delay = due - Date.now();
      return setTimeout(
        () => {
          if (due > Date.now()) timer = schedule();
          else continueQueue();
        },
        Math.max(0, Math.min(delay, 2_147_483_647)),
      );
    }
    let timer = schedule();
    return () => clearTimeout(timer);
  }, [current, queueReady]);

  return { releaseTickets, consumeTicket, blockTask, enqueue, updateTask };
}
