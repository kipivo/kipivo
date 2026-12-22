import { expect, test, vi } from "vitest";
import { decodeLibrary, decodeLibraryWithRecovery, encodeLibrary } from "./library-codec.js";
import { blankThread, completedExchanges, writer, type Library, type Task } from "./library.js";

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

test("edits coalesce behind the in-flight revision and deletion wins over queued writes", async () => {
  const { promise, resolve } = Promise.withResolvers<string>();
  const save = vi
    .fn<(revision: string, content: string | null) => Promise<string>>()
    .mockReturnValueOnce(promise)
    .mockResolvedValueOnce("b")
    .mockResolvedValueOnce("");
  const report = vi.fn();
  const write = writer({ save }, "start", report);
  const first = write(sample());
  await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
  expect(write(sample("stale"))).toBe(first);
  const latest = sample("latest");
  expect(write(latest)).toBe(first);
  resolve("a");
  await first;
  expect(save.mock.calls[1]).toEqual(["a", encodeLibrary(latest)]);
  await write(null);
  expect(save.mock.calls[2]).toEqual(["b", null]);
  expect(report.mock.calls.flat()).toEqual(["saving", "saved", "saving", "saved"]);

  const blocked = Promise.withResolvers<string>();
  save.mockReturnValueOnce(blocked.promise).mockResolvedValueOnce("");
  const pending = write(sample("start again"));
  await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(4));
  expect(write(sample("do not recreate"))).toBe(pending);
  expect(write(null)).toBe(pending);
  blocked.resolve("c");
  await pending;
  expect(save.mock.calls[4]).toEqual(["c", null]);
  expect(save).toHaveBeenCalledTimes(5);
});

test("failed writes keep the original revision and never overwrite another window", async () => {
  const save = vi.fn().mockRejectedValueOnce(new Error("conflict")).mockResolvedValueOnce("next");
  const report = vi.fn();
  const write = writer({ save }, "expected", report);
  await write(sample());
  expect(report).toHaveBeenLastCalledWith("error");
  await write(sample("retry"));
  expect(save.mock.calls.map(([revision]) => revision)).toEqual(["expected", "expected"]);
  expect(report).toHaveBeenLastCalledWith("saved");
  await write(sample("x".repeat(513)));
  expect(save).toHaveBeenCalledTimes(2);
  expect(report).toHaveBeenLastCalledWith("error");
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
