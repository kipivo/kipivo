import { expect, test } from "bun:test";
import { readRunEvents, watchRun } from "./index";

const runId = "018f0f7c-3b5e-7000-8000-010203040506";
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test("reads beyond a full event page and discards duplicate sequence numbers", async () => {
  const cursors = [];
  const rpc = {
    async listEvents({ afterSeq }) {
      cursors.push(afterSeq);
      if (afterSeq === 2) return Array.from({ length: 500 }, (_, index) => ({ seq: index + 3 }));
      return [{ seq: 502 }, { seq: 503 }];
    },
  };
  const result = await readRunEvents(rpc, runId, { afterSeq: 2 });
  expect(cursors).toEqual([2, 502]);
  expect(result.map(({ seq }) => seq)).toEqual(
    Array.from({ length: 501 }, (_, index) => index + 3),
  );
});

test("follows SSE invalidations, recovers the cursor after reconnect and stops at review", async () => {
  const encoder = new TextEncoder();
  const frame = encoder.encode(`event: invalidate\ndata: run:${runId}\n\n`);
  let body;
  let openCount = 0;
  let events = [{ seq: 1 }];
  let status = "running";
  const updates = [];
  const transport = {
    async openStream(topics) {
      expect(topics).toEqual([`run:${runId}`]);
      openCount++;
      return new Response(new ReadableStream({ start: (controller) => (body = controller) }), {
        headers: { "Content-Type": "text/event-stream" },
      });
    },
    rpc: {
      runs: { get: async () => ({ status }) },
      listEvents: async ({ afterSeq }) => events.filter(({ seq }) => seq > afterSeq),
    },
  };
  const finished = watchRun(transport, {
    runId,
    onUpdate: ({ run, events }) => updates.push([run.status, ...events.map(({ seq }) => seq)]),
  });
  await tick();
  body.enqueue(frame);
  body.enqueue(frame);
  await tick();
  expect(updates).toEqual([["running", 1]]);
  body.close();
  events = [{ seq: 1 }, { seq: 2 }];
  status = "awaiting_review";
  await expect(finished).resolves.toEqual({ run: { status: "awaiting_review" }, afterSeq: 2 });
  expect(updates).toEqual([
    ["running", 1],
    ["awaiting_review", 2],
  ]);
  expect(openCount).toBe(2);
});

test("polls when SSE is unavailable and stops at a terminal state", async () => {
  let reads = 0;
  const started = Date.now();
  const transport = {
    openStream: async () => new Response(null, { status: 503 }),
    rpc: {
      runs: { get: async () => ({ status: ++reads === 1 ? "running" : "completed" }) },
      listEvents: async () => [],
    },
  };
  await expect(watchRun(transport, { runId })).resolves.toEqual({
    run: { status: "completed" },
    afterSeq: 0,
  });
  expect(reads).toBe(2);
  expect(Date.now() - started).toBeGreaterThanOrEqual(4900);
}, 8000);

test("aborts the active SSE reader when the caller cancels", async () => {
  const controller = new AbortController();
  let cancelled = false;
  const transport = {
    openStream: async () =>
      new Response(new ReadableStream({ cancel: () => (cancelled = true) }), {
        headers: { "Content-Type": "text/event-stream" },
      }),
    rpc: {
      runs: { get: async () => ({ status: "running" }) },
      listEvents: async () => [],
    },
  };
  const finished = watchRun(transport, { runId, signal: controller.signal });
  const outcome = finished.catch((error) => error);
  await tick();
  controller.abort(new Error("watch cancelled"));
  expect(await outcome).toEqual(new Error("watch cancelled"));
  expect(cancelled).toBe(true);
});
