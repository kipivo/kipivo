import { expect, test } from "vitest";
import { blankThread, completedExchanges, type Run, type Task } from "./library.ts";
import { outstanding, proposals } from "./proposals.ts";
import { canResume, nextTask } from "./task-queue.ts";
import { initialDesk, threadsOf, workbench } from "./workbench.ts";

test("late guest history keeps chats and projects opened while local credentials were pending", () => {
  const current = blankThread("local");
  const local = workbench(initialDesk(), {
    type: "open",
    thread: current,
    project: { key: "local", label: "Local" },
  });
  const previous = { ...blankThread("local"), title: "Earlier in this window" };
  const saved = { ...blankThread("other"), title: "From last window" };
  const restored = workbench(
    { ...local, others: [previous] },
    {
      type: "load",
      data: {
        version: 1,
        threads: [saved, previous],
        projects: [
          { ...local.projects[0]!, key: "other", label: "Other" },
          { ...local.projects[0]!, memory: { ...local.projects[0]!.memory, goal: "Saved goal" } },
        ],
      },
    },
  );
  expect(restored.current.id).toBe(current.id);
  expect(restored.others).toEqual([previous, saved]);
  expect(restored.projects).toHaveLength(2);
  expect(restored.projects.find((p) => p.key === "local")?.memory.goal).toBe("Saved goal");
});

function run(): Run {
  return {
    at: 0,
    started: 10,
    status: "running",
    model: "Model",
    review: false,
    steps: [],
    references: [],
  };
}
function task(): Task {
  return {
    id: "one",
    goal: "Check",
    criteria: "",
    role: "verify",
    model: "model",
    owner: "Model",
    status: "queued",
    review: false,
    temporary: false,
  };
}

test("a failed check pauses handoffs without discarding the answer or duplicating live steps", () => {
  const initial = initialDesk();
  initial.current.tasks = [task()];
  let desk = workbench(initial, { type: "begin", prompt: "Check", run: { ...run(), task: "one" } });
  expect(desk.current.tasks[0]!.status).toBe("running");
  for (const status of ["running", "failed"] as const)
    desk = workbench(desk, {
      type: "event",
      action: { type: "step", step: { id: 1, kind: "check", status } },
    });
  expect(desk.live!.steps).toHaveLength(1);
  expect(workbench(desk, { type: "open", thread: blankThread() })).toBe(desk);
  desk = workbench(desk, { type: "event", action: { type: "message", text: "Observed result" } });
  desk = workbench(desk, { type: "finish", now: 100, unread: true });
  expect(desk.paused).toBe(true);
  expect(desk.current.unread).toBe(true);
  expect(desk.current.tasks[0]!.status).toBe("review");
  expect(desk.current.runs[0]!.steps).toEqual([{ id: 1, kind: "check", status: "failed" }]);
  expect(outstanding(desk.current)).toBe(1);
  expect(completedExchanges(desk.current)).toEqual([
    { user: "Check", assistant: "Observed result" },
  ]);
});

test("only a confirmed interruption for a priority message can continue the queue", () => {
  const desk = workbench(initialDesk(), { type: "begin", prompt: "Check", run: run() });
  const stopping = workbench(desk, { type: "event", action: { type: "stop" } });
  const late = workbench(stopping, { type: "event", action: { type: "message", text: "Late" } });
  const finish = { type: "finish", now: 100, unread: false } as const;
  const stopped = workbench(late, { ...finish, error: "STOPPED" });
  expect(stopped.paused).toBe(true);
  expect(stopped.current.messages).toHaveLength(1);
  expect(completedExchanges(stopped.current)).toEqual([]);
  expect(workbench(late, { ...finish, error: "STOPPED", interrupt: true }).paused).toBe(false);
  expect(workbench(late, { ...finish, error: "PROCESS_FAILED", interrupt: true }).paused).toBe(
    true,
  );
  expect(workbench(late, finish).current.messages.at(-1)?.text).toBe("Late");
});

test("switching chats disarms earlier work, keeps pin order and clears unread on return", () => {
  const initial = initialDesk();
  initial.current.tasks = [task()];
  initial.current.unread = true;
  initial.current.pinned = true;
  const next = { ...blankThread(), title: "New chat", updated: initial.current.updated + 1 };
  const switched = workbench(initial, { type: "open", thread: next });
  expect(threadsOf(switched).map((t) => t.id)).toEqual([initial.current.id, next.id]);
  expect(switched.others[0]!.tasks[0]!.status).toBe("blocked");
  expect(outstanding(switched.others[0]!)).toBe(1);
  const restored = workbench(switched, { type: "open", thread: switched.others[0]! });
  expect(restored.current.unread).toBe(false);
  expect(restored.current.tasks[0]!.status).toBe("blocked");
  expect(restored.others.map((t) => t.id)).toEqual([next.id]);
});

test("review only offers a completed, requested patch and scopes decisions to its message", () => {
  const thread = blankThread("selected");
  const block = "```diff\n--- a/file\n+++ b/file\n@@ -1 +1 @@\n-before\n+after\n```";
  thread.messages = [
    { role: "user", text: block },
    { role: "assistant", text: block + "\n" + block },
  ];
  const review = run();
  thread.runs.push(review);
  expect(proposals(thread)).toEqual([]);
  review.review = true;
  expect(proposals(thread)).toEqual([]);
  review.status = "done";
  expect(proposals(thread).map((p) => p.key)).toEqual(["1.0", "1.1"]);
  thread.decisions["1.0"] = "dismissed";
  expect(outstanding(thread)).toBe(1);
  thread.project = null;
  expect(proposals(thread)).toEqual([]);
});

test("stopping an assignment terminates only its dependents, leaving unrelated work paused", () => {
  const desk = initialDesk();
  desk.current.tasks = [
    { ...task(), role: "implement" },
    { ...task(), id: "two", role: "review", after: "one" },
    { ...task(), id: "three", after: "two" },
    { ...task(), id: "other" },
  ];
  const active = workbench(desk, {
    type: "begin",
    prompt: "Check",
    run: { ...run(), task: "one" },
  });
  const stopped = workbench(active, { type: "finish", error: "STOPPED", now: 100, unread: false });
  expect(stopped.current.tasks.map((t) => t.status)).toEqual([
    "canceled",
    "canceled",
    "canceled",
    "queued",
  ]);
  expect(stopped.paused).toBe(true);
  expect(nextTask(stopped.current, 100)?.id).toBe("other");
});

test("only a live matching grant can resume writes and attachments cannot travel to another chat", () => {
  const desk = initialDesk();
  const action: Task = { ...task(), role: "implement" };
  expect(canResume(action, "workspaceWrite", "workspaceWrite")).toBe(true);
  expect(canResume(action, "workspaceWrite")).toBe(false);
  expect(canResume(action, "fullAccess", "workspaceWrite")).toBe(false);
  expect(canResume(action, "readOnly", "workspaceWrite")).toBe(true);
  expect(canResume({ ...action, due: 200 }, "fullAccess", "fullAccess")).toBe(false);
  expect(canResume({ ...action, afterTurn: 0 }, "fullAccess", "fullAccess")).toBe(false);
  expect(canResume(task(), "workspaceWrite", "workspaceWrite")).toBe(false);
  desk.current.tasks = [{ ...task(), temporary: true, role: "message" }];
  const switched = workbench(desk, { type: "open", thread: blankThread() });
  expect(switched.others[0]!.tasks[0]!.status).toBe("canceled");
  expect(outstanding(switched.others[0]!)).toBe(0);
});

test("event rules accept queued user messages but never trigger from another assignment", () => {
  const thread = blankThread();
  thread.tasks = [
    { ...task(), afterTurn: 0 },
    { ...task(), id: "user", role: "message", status: "done" },
  ];
  thread.runs = [{ ...run(), task: "assignment", status: "done" }];
  expect(nextTask(thread, 10)).toBeUndefined();
  thread.runs.push({ ...run(), at: 2, status: "failed" });
  expect(nextTask(thread, 10)).toBeUndefined();
  thread.runs.push({ ...run(), at: 4, task: "user", status: "done" });
  expect(nextTask(thread, 10)?.id).toBe("one");
});
