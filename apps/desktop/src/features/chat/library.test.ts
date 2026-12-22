import { expect, test, vi } from "vitest";
import { decodeLibrary, decodeLibraryWithRecovery, encodeLibrary } from "./library-codec.js";
import {
  blankMemory,
  blankThread,
  completedExchanges,
  writer,
  type Library,
  type LibraryChange,
  type Task,
  type Thread,
} from "./library.js";

function sample(title = "Example"): Library {
  return { version: 1, projects: [], threads: [{ ...blankThread(), title }] };
}

test("history saves public answers but never drafts, embedded context or permission state", () => {
  const library = sample();
  const thread = library.threads[0]!;
  const task: Task = {
    id: "t1",
    goal: "Draft goal",
    criteria: "",
    role: "message",
    model: "model",
    owner: "Model",
    status: "queued",
    review: false,
    temporary: true,
  };
  thread.tasks = [task, { ...task, id: "t2", goal: "User goal", temporary: false }];
  thread.messages = [
    { role: "user", text: "One" },
    { role: "assistant", text: "A" },
    { role: "assistant", text: "B" },
    { role: "user", text: "Two" },
    { role: "assistant", text: "unfinished" },
  ];
  thread.runs = [
    {
      at: 0,
      started: 10,
      ended: 20,
      steps: [],
      model: "Model",
      references: ["notes.txt"],
      status: "done",
      review: false,
    },
    {
      at: 3,
      started: 30,
      steps: [{ id: 1, kind: "read", status: "running" }],
      model: "Model",
      references: [],
      status: "running",
      review: false,
    },
  ];
  Object.assign(thread, {
    resume: "private-handle",
    access: "full-access",
    parts: ["temporary-image"],
  });
  Object.assign(thread.runs[0]!, { context: "temporary-prompt", image: "temporary-bytes" });
  const encoded = encodeLibrary(library);
  expect(encoded).not.toMatch(/private-handle|full-access|temporary-|Draft goal/);
  const restored = decodeLibrary(encoded).threads[0]!;
  expect(restored.tasks).toEqual([
    { ...task, id: "t2", goal: "User goal", temporary: false, status: "blocked" },
  ]);
  expect(restored.unread).toBe(true);
  expect(restored.runs[1]).toMatchObject({
    status: "interrupted",
    steps: [{ status: "interrupted" }],
  });
  expect(completedExchanges(restored)).toEqual([{ user: "One", assistant: "A\n\nB" }]);
  expect(thread.tasks).toHaveLength(2);
  expect(thread.runs[1]!.status).toBe("running");
});

test("malformed or ambiguous history cannot rebind exchanges or project keys", () => {
  const library = sample();
  const thread = library.threads[0]!;
  function check() {
    expect(() => decodeLibrary(JSON.stringify(library))).toThrow();
  }
  thread.project = "missing";
  check();
  thread.project = null;
  library.threads.push(thread);
  check();
  library.threads.pop();
  thread.messages.push({ role: "user", text: "orphan" });
  check();
  expect(() => decodeLibrary("[]")).toThrow();
  expect(() => decodeLibrary("{")).toThrow();
});

function thread(id: string, title: string): Thread {
  return { ...blankThread(), id, title };
}

function stored(title = "Example"): Library {
  return { version: 1, projects: [], threads: [thread("example", title)] };
}

type Save = (revision: string, change: LibraryChange | null) => Promise<string>;

test("edits coalesce behind the in-flight revision and deletion wins over queued writes", async () => {
  const { promise, resolve } = Promise.withResolvers<string>();
  const save = vi
    .fn<Save>()
    .mockReturnValueOnce(promise)
    .mockResolvedValueOnce("b")
    .mockResolvedValueOnce("");
  const report = vi.fn();
  const write = writer({ save }, "start", report);
  const first = write(stored("first"));
  await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
  expect(write(stored("stale"))).toBe(first);
  const latest = stored("latest");
  expect(write(latest)).toBe(first);
  resolve("a");
  await first;
  expect(save.mock.calls[1]![0]).toBe("a");
  const change = save.mock.calls[1]![1]!;
  expect(change.projects).toBeUndefined();
  expect(change.threads).toHaveLength(1);
  expect(JSON.parse(change.threads[0]!.content!).title).toBe("latest");
  await write(null);
  expect(save.mock.calls[2]).toEqual(["b", null]);
  expect(report.mock.calls.flat()).toEqual(["saving", "saved", "saving", "saved"]);

  const blocked = Promise.withResolvers<string>();
  save.mockReturnValueOnce(blocked.promise).mockResolvedValueOnce("");
  const pending = write(stored("start again"));
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(4));
  expect(write(stored("do not recreate"))).toBe(pending);
  expect(write(null)).toBe(pending);
  blocked.resolve("c");
  await pending;
  expect(save.mock.calls[4]).toEqual(["c", null]);
  expect(save).toHaveBeenCalledTimes(5);
});

test("failed writes keep the original revision and never overwrite another window", async () => {
  const save = vi
    .fn<Save>()
    .mockRejectedValueOnce(new Error("conflict"))
    .mockResolvedValueOnce("next");
  const report = vi.fn();
  const write = writer({ save }, "expected", report);
  await write(stored());
  expect(report).toHaveBeenLastCalledWith("error");
  await write(stored("retry"));
  expect(save.mock.calls.map(([revision]) => revision)).toEqual(["expected", "expected"]);
  expect(report).toHaveBeenLastCalledWith("saved");
  await write(stored("x".repeat(513)));
  expect(save).toHaveBeenCalledTimes(2);
  expect(report).toHaveBeenLastCalledWith("error");
});

test("enabling history on an empty workspace still persists the choice", async () => {
  const save = vi
    .fn<Save>()
    .mockResolvedValueOnce("r1")
    .mockResolvedValueOnce("")
    .mockResolvedValueOnce("r2");
  const write = writer({ save }, "", vi.fn());
  await write({ version: 1, projects: [], threads: [] });
  expect(save.mock.calls).toEqual([["", { threads: [] }]]);
  await write({ version: 1, projects: [], threads: [] });
  expect(save).toHaveBeenCalledOnce();
  await write(null);
  await write({ version: 1, projects: [], threads: [] });
  expect(save.mock.calls.slice(1)).toEqual([
    ["r1", null],
    ["", { threads: [] }],
  ]);
});

test("a no-op save does not wedge the writer or flash saving before a later change", async () => {
  const initial: Library = { version: 1, projects: [], threads: [thread("one", "One")] };
  const save = vi.fn<Save>().mockResolvedValue("r2");
  const report = vi.fn();
  const write = writer({ save }, "r1", report, initial);
  await write(initial);
  expect(save).not.toHaveBeenCalled();
  expect(report.mock.calls.flat()).toEqual(["saved"]);
  await write({ ...initial, threads: [thread("one", "Changed")] });
  expect(save).toHaveBeenCalledOnce();
  expect(save.mock.calls[0]![1]!.threads.map((item) => item.id)).toEqual(["one"]);
  expect(report.mock.calls.flat()).toEqual(["saved", "saving", "saved"]);
});

test("duplicate thread IDs are rejected before calling storage", async () => {
  const save = vi.fn<Save>().mockResolvedValue("r1");
  const report = vi.fn();
  const write = writer({ save }, "", report);
  await write({ version: 1, projects: [], threads: [thread("dup", "A"), thread("dup", "B")] });
  expect(save).not.toHaveBeenCalled();
  expect(report).toHaveBeenLastCalledWith("error");
});

test("a restored baseline writes only changed threads and projects", async () => {
  const one = thread("one", "One");
  const two = thread("two", "Two");
  const p = { key: "p1", label: "P", memory: blankMemory };
  const initial: Library = { version: 1, projects: [p], threads: [one, two] };
  const save = vi.fn<Save>().mockResolvedValue("r1");
  const write = writer({ save }, "r0", vi.fn(), initial);

  const changedTwo = { ...two, title: "Changed" };
  await write({ version: 1, projects: [p], threads: [one, changedTwo] });
  expect(save.mock.calls[0]![0]).toBe("r0");
  expect(save.mock.calls[0]![1]!.projects).toBeUndefined();
  expect(save.mock.calls[0]![1]!.threads.map((item) => item.id)).toEqual(["two"]);
  expect(JSON.parse(save.mock.calls[0]![1]!.threads[0]!.content!).title).toBe("Changed");

  const moved = { ...p, label: "Q" };
  await write({ version: 1, projects: [moved], threads: [one, changedTwo] });
  expect(save.mock.calls[1]![1]!.threads).toEqual([]);
  expect(JSON.parse(save.mock.calls[1]![1]!.projects!)[0].label).toBe("Q");

  await write({ version: 1, projects: [moved], threads: [changedTwo] });
  expect(save.mock.calls[2]![1]!.threads).toEqual([{ id: "one", content: null }]);
  expect(save.mock.calls[2]![1]!.projects).toBeUndefined();

  await write({ version: 1, projects: [moved], threads: [changedTwo] });
  expect(save).toHaveBeenCalledTimes(3);
});

test("a rejected patch is resent with every pending change on retry", async () => {
  const one = thread("one", "One");
  const two = thread("two", "Two");
  const initial: Library = { version: 1, projects: [], threads: [one, two] };
  const save = vi
    .fn<Save>()
    .mockRejectedValueOnce(new Error("conflict"))
    .mockResolvedValueOnce("r2");
  const report = vi.fn();
  const write = writer({ save }, "r1", report, initial);

  const first = { ...two, title: "First edit" };
  await write({ version: 1, projects: [], threads: [one, first] });
  expect(report).toHaveBeenLastCalledWith("error");

  const both = { ...one, title: "Second edit" };
  await write({ version: 1, projects: [], threads: [both, first] });
  expect(report).toHaveBeenLastCalledWith("saved");
  expect(save.mock.calls[1]![0]).toBe("r1");
  const resent = save.mock.calls[1]![1]!.threads.map((item) => item.id).sort();
  expect(resent).toEqual(["one", "two"]);
});

test("recovery skips a single corrupted thread while keeping intact siblings", () => {
  const intact = { ...blankThread(), title: "Good chat" };
  const broken = {
    ...blankThread(),
    title: "Broken chat",
    messages: [{ role: "user" as const, text: "orphan" }],
  };
  const payload = JSON.stringify({
    version: 1,
    projects: [],
    threads: [intact, broken, { id: "", bad: true }],
  });
  expect(() => decodeLibrary(payload)).toThrow();
  const recovered = decodeLibraryWithRecovery(payload);
  expect(recovered.skipped).toBe(2);
  expect(recovered.data.threads.map((t) => t.id)).toEqual([intact.id]);

  // Files where every thread is invalid or thread IDs collide still fail closed.
  expect(() =>
    decodeLibraryWithRecovery(JSON.stringify({ version: 1, projects: [], threads: [broken] })),
  ).toThrow();
  expect(() =>
    decodeLibraryWithRecovery(
      JSON.stringify({ version: 1, projects: [], threads: [intact, intact] }),
    ),
  ).toThrow();
});
