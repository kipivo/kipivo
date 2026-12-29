import { expect, test, vi } from "vitest";
import { createTurnStream, updatePending } from "./turn-stream.js";

function fixture() {
  const frames = {
    requestAnimationFrame: vi.fn((_callback: FrameRequestCallback) => 0),
    cancelAnimationFrame: vi.fn(),
  };
  const handlers = {
    requestStop: vi.fn<(runId: string) => Promise<boolean>>().mockResolvedValue(true),
    requestSteer: vi
      .fn<(runId: string, text: string) => Promise<boolean>>()
      .mockResolvedValue(true),
    onUpdate: vi.fn(),
    onStopping: vi.fn(),
    onError: vi.fn(),
  };
  return { ...handlers, frames, stream: createTurnStream(handlers, frames) };
}

test("the first nonempty token is immediate and later text is grouped by frame", () => {
  const { stream, frames, onUpdate } = fixture();
  const runId = "active";
  stream.receive({ runId, type: "started" });
  stream.receive({ runId, type: "delta", text: "" });
  stream.receive({ runId, type: "delta", text: "北" });
  expect(onUpdate.mock.calls).toEqual([[{ type: "delta", text: "北" }]]);
  expect(frames.requestAnimationFrame).not.toHaveBeenCalled();
  for (const text of ["京", "天气"]) stream.receive({ runId, type: "delta", text });
  expect(frames.requestAnimationFrame).toHaveBeenCalledTimes(1);
  expect(onUpdate).toHaveBeenCalledTimes(1);
  frames.requestAnimationFrame.mock.calls[0]![0](16);
  expect(onUpdate).toHaveBeenLastCalledWith({ type: "delta", text: "京天气" });
  stream.finish();
  expect(onUpdate).toHaveBeenCalledTimes(2);
});

test("events and completion flush buffered text even if WebView frames are suspended", () => {
  const { stream, frames, onUpdate } = fixture();
  const runId = "active";
  stream.receive({ runId, type: "started" });
  stream.receive({ runId, type: "delta", text: "one" });
  stream.receive({ runId, type: "delta", text: "two" });
  stream.receive({ runId, type: "replace", text: "new" });
  stream.receive({ runId, type: "delta", text: " end" });
  stream.finish();
  stream.receive({ runId, type: "delta", text: "late" });
  expect(frames.cancelAnimationFrame.mock.calls).toEqual([[0], [0]]);
  expect(onUpdate.mock.calls).toEqual([
    [{ type: "delta", text: "one" }],
    [{ type: "delta", text: "two" }],
    [{ type: "replace", text: "new" }],
    [{ type: "delta", text: " end" }],
  ]);
});

test("switching chat discards the old frame even when its turn resolves later", () => {
  const { stream, frames, onUpdate } = fixture();
  const runId = "previous";
  stream.receive({ runId, type: "started" });
  stream.receive({ runId, type: "delta", text: "shown" });
  stream.receive({ runId, type: "delta", text: "stale" });
  stream.close();
  expect(frames.cancelAnimationFrame).toHaveBeenCalledWith(0);
  frames.requestAnimationFrame.mock.calls[0]![0](16);
  stream.finish();
  expect(onUpdate.mock.calls).toEqual([[{ type: "delta", text: "shown" }]]);
});

test("a stop before the first event is sent once to the announced run", () => {
  const { stream, requestStop, onStopping, onUpdate } = fixture();
  stream.stop();
  stream.stop();
  stream.receive({ type: "delta", runId: "unannounced", text: "early" });
  stream.receive({ type: "started", runId: "" });
  expect(onStopping.mock.calls).toEqual([[true]]);
  expect(requestStop).not.toHaveBeenCalled();
  stream.receive({ type: "started", runId: "first" });
  stream.receive({ type: "started", runId: "other" });
  stream.stop();
  expect(requestStop.mock.calls).toEqual([["first"]]);
  expect(onUpdate).not.toHaveBeenCalled();
});

test("closing a submission discards a queued stop and late events", () => {
  const { stream, requestStop, onUpdate } = fixture();
  stream.stop();
  stream.close();
  stream.receive({ type: "started", runId: "late" });
  stream.receive({ type: "delta", runId: "late", text: "old" });
  stream.stop();
  expect(requestStop).not.toHaveBeenCalled();
  expect(onUpdate).not.toHaveBeenCalled();
});

test("a late stop rejection cannot reset the next submission's controls", async () => {
  const { stream, requestStop, onStopping, onError } = fixture();
  const reply = Promise.withResolvers<boolean>();
  requestStop.mockReturnValueOnce(reply.promise);
  stream.receive({ type: "started", runId: "old" });
  const result = stream.stop();
  stream.close();
  reply.reject(new Error("closed"));
  await result;
  expect(onStopping.mock.calls).toEqual([[true]]);
  expect(onError).not.toHaveBeenCalled();
});

test("a refused or failed stop leaves the current run stoppable", async () => {
  const { stream, requestStop, onStopping, onError } = fixture();
  const error = new Error("disconnected");
  requestStop.mockResolvedValueOnce(false).mockRejectedValueOnce(error);
  stream.receive({ type: "started", runId: "current" });
  await stream.stop();
  await stream.stop();
  await stream.stop();
  expect(requestStop.mock.calls).toEqual([["current"], ["current"], ["current"]]);
  expect(onError).toHaveBeenCalledWith(error);
  expect(onStopping.mock.calls).toEqual([[true], [false], [true], [false], [true]]);
});

test("stream updates preserve order and replace the matching step", () => {
  const input = { question: "task", steps: [], answer: "", error: "" };
  const pending = [
    { type: "step", sequence: 1, kind: "search", status: "running" },
    { type: "delta", text: "one " },
    { type: "delta", text: "two" },
    { type: "step", sequence: 1, kind: "search", status: "succeeded" },
    { type: "change", text: "foo.ts", added: 2, removed: 1 },
  ].reduce<ReturnType<typeof updatePending>>(updatePending, input);
  expect(pending.answer).toBe("one two");
  expect(pending.steps).toHaveLength(2);
  expect(pending.steps[0]?.status).toBe("succeeded");
  expect(input.steps).toHaveLength(0);
  expect(updatePending(pending, { type: "replace", text: "revised" }).answer).toBe("revised");
});

test("a retried turn ignores stale text and reused step numbers", () => {
  let pending: ReturnType<typeof updatePending> = {
    question: "retry",
    steps: [],
    answer: "",
    error: "",
  };
  const stream = createTurnStream({
    requestStop: async () => true,
    onStopping: () => {},
    onError: () => {},
    onUpdate: (event) => {
      pending = updatePending(pending, event);
    },
  });
  stream.receive({ type: "started", runId: "retry" });
  stream.receive({ type: "delta", runId: "retry", text: "new" });
  stream.receive({ type: "step", runId: "retry", sequence: 1, kind: "read", status: "running" });
  stream.receive({ type: "started", runId: "denied" });
  stream.receive({ type: "replace", runId: "denied", text: "old" });
  stream.receive({ type: "step", runId: "denied", sequence: 1, kind: "edit", status: "failed" });
  expect(pending.answer).toBe("new");
  expect(pending.steps).toEqual([{ type: "step", sequence: 1, kind: "read", status: "running" }]);
});

test("steer forwards text to the announced active run and ignores closed or stopping turns", async () => {
  const { stream, requestSteer, onError } = fixture();
  expect(await stream.steer("too early")).toBe(false);
  expect(requestSteer).not.toHaveBeenCalled();

  stream.receive({ type: "started", runId: "active-run" });
  expect(await stream.steer("focus on tests")).toBe(true);
  expect(requestSteer).toHaveBeenCalledWith("active-run", "focus on tests");

  const err = new Error("transport");
  requestSteer.mockRejectedValueOnce(err);
  expect(await stream.steer("retry")).toBe(false);
  expect(onError).toHaveBeenCalledWith(err);

  stream.stop();
  expect(await stream.steer("after stop")).toBe(false);
});
