import { describe, expect, jest, mock, test } from "bun:test";
import type { RpcOutput } from "@kipivo/protocol";
import fixture from "@kipivo/protocol/fixtures/console.json";
import { QueryClient, QueryObserver, type QueryObserverOptions } from "@tanstack/react-query";
import {
  createTransport,
  readEventStream,
  subscribeToInvalidations,
  type ClientOptions,
  type Topic,
} from "./index";
import { createKipivoClient, keys } from "./queries";

const { workspace, review, secondRunId } = fixture;
const runTopic: Topic = `run:${review.id}`;
const workspaceTopic: Topic = `workspace:${workspace.id}`;
const encoder = new TextEncoder();
const invalidate = (topic: Topic) => encoder.encode(`event: invalidate\ndata: ${topic}\n\n`);
const sse = (body: BodyInit | null) =>
  new Response(body, { headers: { "Content-Type": "text/event-stream; charset=utf-8" } });
const rpcResponse = (json: unknown) => Response.json({ json });

type RunEvent = RpcOutput["listEvents"][number];

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((finish) => {
    resolve = finish;
  });
  return { promise, resolve };
}

async function until(condition: () => boolean) {
  const deadline = Date.now() + 1200;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("Timed out waiting for query update");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const options = (
  fetch: ClientOptions["fetch"],
  auth: ClientOptions["auth"] = { kind: "cookie" },
): ClientOptions => ({
  baseUrl: "https://api.example.test/",
  fetch,
  auth,
});

test("SSE frames survive arbitrary boundaries, CR/LF variants, UTF-8 and comments", async () => {
  const bytes = encoder.encode(
    "\uFEFF: heartbeat\r\nevent: invalidate\rdata: 审核\r\ndata: ready\n\r\ndata:\n\ndata: incomplete",
  );
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    },
  });
  const frames: { event: string; data: string }[] = [];
  await readEventStream(stream, (frame) => frames.push(frame));
  expect(frames).toEqual([
    { event: "invalidate", data: "审核\nready" },
    { event: "message", data: "" },
  ]);
});

test("host fetch handles cookie and rotating bearer auth for RPC and SSE", async () => {
  const fetch = mock((input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    if (new URL(request.url).pathname === "/sse") return Promise.resolve(sse(": connected\n\n"));
    return Promise.resolve(rpcResponse([workspace]));
  });
  const cookieTransport = createTransport(options(fetch));
  expect<unknown>(await cookieTransport.rpc.workspaces.list({})).toEqual([workspace]);
  await cookieTransport.openStream(
    [workspaceTopic, workspaceTopic, runTopic],
    new AbortController().signal,
  );
  const cookieCalls = fetch.mock.calls.map(([input, init]) => new Request(input, init));
  expect(fetch.mock.calls.map(([, init]) => init?.credentials)).toEqual(["include", "include"]);
  expect(cookieCalls.every((request) => !request.headers.has("Authorization"))).toBe(true);
  expect(new URL(cookieCalls[1]!.url).searchParams.getAll("topic")).toEqual([
    workspaceTopic,
    runTopic,
  ]);

  fetch.mockClear();
  let token = "one";
  const bearerTransport = createTransport(
    options(fetch, { kind: "bearer", getToken: () => token }),
  );
  await bearerTransport.rpc.workspaces.list({});
  token = "two";
  await bearerTransport.openStream([runTopic], new AbortController().signal);
  const bearerCalls = fetch.mock.calls.map(([input, init]) => new Request(input, init));
  expect(fetch.mock.calls.map(([, init]) => init?.credentials)).toEqual(["omit", "omit"]);
  expect(bearerCalls.map((request) => request.headers.get("Authorization"))).toEqual([
    "Bearer one",
    "Bearer two",
  ]);
});

test("SSE backs off on failed connections, reconnects after EOF, and cancels an open stream", async () => {
  const nextTurn = setImmediate;
  jest.useFakeTimers({ now: 0 });
  const abort = new AbortController();
  const attempts: number[] = [];
  const signals: Topic[] = [];
  const errors: unknown[] = [];
  const cancelled = mock(() => {});
  const fetch = mock(async () => {
    attempts.push(Date.now());
    if (attempts.length <= 2) return new Response(null, { status: 503 });
    if (attempts.length === 3) return sse(": heartbeat\n\n");
    return sse(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(invalidate(workspaceTopic));
          controller.enqueue(invalidate(runTopic));
        },
        cancel: cancelled,
      }),
    );
  });
  let connections = 0;
  const subscription = subscribeToInvalidations(createTransport(options(fetch)).openStream, {
    topics: [runTopic],
    signal: abort.signal,
    onConnect: () => connections++,
    onError: (error) => errors.push(error),
    onInvalidate: (topic) => {
      signals.push(topic);
      abort.abort();
    },
    retry: { initialMs: 10, maxMs: 80 },
  });
  try {
    for (const attempt of [1, 2, 3]) {
      // Let the mocked response settle and the subscription schedule its next retry.
      await new Promise(nextTurn);
      expect(fetch).toHaveBeenCalledTimes(attempt);
      expect(jest.getTimerCount()).toBe(1);
      jest.advanceTimersToNextTimer();
    }
    await new Promise(nextTurn);
    expect(abort.signal.aborted).toBe(true);
  } finally {
    abort.abort();
    jest.useRealTimers();
    await subscription;
  }
  expect(errors).toHaveLength(2);
  expect(attempts).toEqual([0, 10, 30, 70]);
  expect(connections).toBe(2);
  expect(signals).toEqual([runTopic]);
  expect(cancelled).toHaveBeenCalledTimes(1);
});

describe("query integration", () => {
  test("paginates afterSeq, retains prior events and deduplicates repeated rows", async () => {
    const requests: number[] = [];
    const events: RunEvent[] = Array.from({ length: 501 }, (_, index) => ({
      seq: index + 1,
      kind: "step",
      payload: null,
    }));
    const queryClient = new QueryClient();
    const client = createKipivoClient(
      options(async (request) => {
        const {
          json: { afterSeq },
        } = (await (request as Request).json()) as { json: { afterSeq: number } };
        requests.push(afterSeq);
        if (afterSeq === 0) return rpcResponse(events.slice(0, 500));
        if (afterSeq === 500) return rpcResponse(events.slice(500));
        return rpcResponse([events[500], { ...events[500]!, seq: 502 }]);
      }),
      queryClient,
    );
    const query = client.queries.events(workspace.id, review.id);
    expect(await queryClient.fetchQuery(query)).toHaveLength(501);
    expect((await queryClient.fetchQuery(query)).map(({ seq }) => seq)).toEqual(
      events.map(({ seq }) => seq).concat(502),
    );
    expect(requests).toEqual([0, 500, 501]);
  });

  test("scopes invalidations, catches signals during a fetch, and refreshes on foreground", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity, gcTime: Infinity } },
    });
    const requests: { runId: string; afterSeq: number }[] = [];
    let projectReads = 0;
    let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
    let foreground: (() => void) | undefined;
    let blockedResponse: ReturnType<typeof deferred> | undefined;
    let available: RunEvent[] = [];
    const disposed = mock(() => {});
    const event: RunEvent = { seq: 1, kind: "step", payload: null };
    const client = createKipivoClient(
      options(async (input) => {
        if (typeof input === "string") {
          return sse(
            new ReadableStream<Uint8Array>({
              start(controller) {
                stream = controller;
              },
            }),
          );
        }
        const request = input as Request;
        if (request.url.endsWith("/projects/list")) {
          projectReads++;
          return rpcResponse(fixture.projects);
        }
        const {
          json: { runId, afterSeq },
        } = (await request.json()) as { json: { runId: string; afterSeq: number } };
        requests.push({ runId, afterSeq });
        const snapshot = available.filter((item) => item.seq > afterSeq);
        if (runId === review.id && blockedResponse) {
          const blocked = blockedResponse;
          blockedResponse = undefined;
          await blocked.promise;
        }
        return rpcResponse(snapshot);
      }),
      queryClient,
    );
    const watch = <TData, TKey extends readonly unknown[]>(
      query: QueryObserverOptions<TData, Error, TData, TData, TKey>,
    ) => new QueryObserver(queryClient, query).subscribe(() => {});
    const watchers = [
      watch(client.queries.events(workspace.id, review.id)),
      watch(client.queries.events(workspace.id, secondRunId)),
      watch(client.queries.projects(workspace.id)),
    ];
    await until(() => queryClient.isFetching() === 0);
    const disconnect = client.connect({
      workspaceId: workspace.id,
      runIds: [review.id],
      onForeground: (refresh) => {
        foreground = refresh;
        return disposed;
      },
    });
    try {
      await until(
        () =>
          Boolean(stream) &&
          requests.length >= 4 &&
          projectReads >= 2 &&
          queryClient.isFetching() === 0,
      );
      const afterConnect = requests.length;
      const projectAfterConnect = projectReads;
      stream!.enqueue(invalidate(workspaceTopic));
      await until(() => projectReads > projectAfterConnect);
      expect(requests).toHaveLength(afterConnect);

      const blocked = deferred();
      blockedResponse = blocked;
      stream!.enqueue(invalidate(runTopic));
      await until(() => !blockedResponse);
      available = [event];
      stream!.enqueue(invalidate(runTopic));
      blocked.resolve();
      await until(
        () =>
          queryClient.getQueryData<RunEvent[]>(keys.events(workspace.id, review.id))?.length === 1,
      );
      expect(requests.slice(afterConnect).every(({ runId }) => runId === review.id)).toBe(true);

      available = [event, { ...event, seq: 2 }];
      foreground!();
      await until(
        () =>
          queryClient.getQueryData<RunEvent[]>(keys.events(workspace.id, review.id))?.length === 2,
      );
      expect(requests).toContainEqual({ runId: review.id, afterSeq: 1 });
      expect(requests.slice(afterConnect).some(({ runId }) => runId === secondRunId)).toBe(true);
    } finally {
      disconnect();
      watchers.forEach((stop) => stop());
      queryClient.clear();
    }
    expect(disposed).toHaveBeenCalledTimes(1);
  });
});
