import { conversation, emptyChat, type Conversation } from "@kipivo/client/agent";
import {
  blankMemory,
  blankThread,
  settleSteps,
  type Library,
  type Project,
  type Run,
  type Thread,
} from "./library.js";
import { changeTask } from "./task-queue.js";

export type Desk = {
  transcript: Conversation;
  current: Thread;
  others: Thread[];
  projects: Project[];
  live: Run | null;
  paused: boolean;
};

export function initialDesk(): Desk {
  return {
    transcript: emptyChat,
    current: blankThread(),
    others: [],
    projects: [],
    live: null,
    paused: false,
  };
}

type ChatAction = Parameters<typeof conversation>[1];
type Action =
  | { type: "load"; data: Library }
  | { type: "open"; thread: Thread; project?: { key: string; label: string }; discard?: boolean }
  | { type: "update"; edit: (desk: Desk) => Desk }
  | { type: "begin"; prompt: string; run: Run }
  | { type: "event"; action: ChatAction }
  | { type: "finish"; error?: string; now: number; unread: boolean; interrupt?: boolean };

export function populated(t: Thread) {
  return t.messages.length > 0 || t.tasks.length > 0 || !!t.title;
}

export function threadsOf({ current, others }: Pick<Desk, "current" | "others">) {
  return (populated(current) ? [current, ...others] : [...others]).sort(
    (a, b) => Number(b.pinned) - Number(a.pinned) || b.updated - a.updated,
  );
}

function pause(thread: Thread) {
  return {
    ...thread,
    tasks: thread.tasks.map((task) =>
      task.status === "queued"
        ? { ...task, status: task.temporary ? ("canceled" as const) : ("blocked" as const) }
        : task,
    ),
  };
}

export function workbench(desk: Desk, event: Action): Desk {
  const { current, transcript, live } = desk;
  switch (event.type) {
    case "load": {
      // Local use can start while the credential store is still resolving a guest.
      const ids = new Set([current.id, ...desk.others.map((thread) => thread.id)]);
      const projects = new Map(event.data.projects.map((project) => [project.key, project]));
      for (const project of desk.projects) {
        const saved = projects.get(project.key);
        if (!saved || Object.values(project.memory).some(Boolean))
          projects.set(project.key, project);
      }
      return {
        ...desk,
        others: [...desk.others, ...event.data.threads.filter((thread) => !ids.has(thread.id))],
        projects: [...projects.values()],
      };
    }
    case "update":
      return event.edit(desk);
    case "open": {
      if (live || transcript.phase !== "idle") return desk;
      const { thread, project } = event;
      const others = desk.others.filter((t) => t.id !== thread.id);
      if (!event.discard && current.id !== thread.id && populated(current))
        others.push(pause(current));
      const projects =
        project && !desk.projects.some((p) => p.key === project.key)
          ? [...desk.projects, { ...project, memory: blankMemory }]
          : desk.projects;
      return {
        ...desk,
        current: { ...thread, unread: false },
        others,
        projects,
        paused: false,
        transcript: conversation(transcript, { type: "restore", messages: thread.messages }),
      };
    }
    case "begin": {
      if (live || transcript.phase !== "idle") return desk;
      const { run } = event;
      const next = conversation(transcript, { type: "send", prompt: event.prompt });
      return {
        ...desk,
        live: run,
        transcript: next,
        current: {
          ...current,
          updated: run.started,
          unread: false,
          messages: next.messages,
          runs: [...current.runs, run],
          tasks: current.tasks.map((t) =>
            t.id === run.task ? { ...t, status: "running", at: run.at } : t,
          ),
        },
      };
    }
    case "event": {
      const { action } = event;
      const next = conversation(transcript, action);
      if (!live || action.type !== "step" || transcript.phase === "stopping")
        return { ...desk, transcript: next };
      const index = live.steps.findIndex((s) => s.id === action.step.id);
      const steps = index < 0 ? [...live.steps, action.step] : live.steps.with(index, action.step);
      return { ...desk, transcript: next, live: { ...live, steps } };
    }
    case "finish": {
      const { error, unread, now, interrupt } = event;
      const next = conversation(
        transcript,
        error ? { type: "failed", reason: error } : { type: "done" },
      );
      if (!live) return { ...desk, transcript: next };
      const run: Run = {
        ...live,
        ended: now,
        steps: settleSteps(live.steps, !!error),
        status: error === "STOPPED" ? "stopped" : error ? "failed" : "done",
      };
      const failedCheck = run.steps.some((s) => s.kind === "check" && s.status === "failed");
      const task = current.tasks.find((item) => item.id === live.task);
      const outcome =
        error === "STOPPED"
          ? "canceled"
          : error
            ? "blocked"
            : task?.role === "message"
              ? "done"
              : "review";
      return {
        ...desk,
        live: null,
        transcript: next,
        paused: desk.paused || (!!error && !(interrupt && error === "STOPPED")) || failedCheck,
        current: {
          ...current,
          messages: next.messages,
          unread,
          updated: now,
          runs: current.runs.with(-1, run),
          tasks: task ? changeTask(current, task.id, outcome).tasks : current.tasks,
        },
      };
    }
  }
}

export function changeThread(desk: Desk, id: string, edit: (thread: Thread) => Thread): Desk {
  if (desk.current.id === id) return { ...desk, current: edit(desk.current) };
  return { ...desk, others: desk.others.map((t) => (t.id === id ? edit(t) : t)) };
}
