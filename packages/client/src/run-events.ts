import { id, isTerminal, type RpcOutput } from "@kipivo/protocol";
import { subscribeToInvalidations } from "./sse";
import type { createTransport, KipivoRpc } from "./transport";

const eventPageSize = 500;
const pollIntervalMs = 5000;

type Run = RpcOutput["runs"]["get"];
type RunEvents = RpcOutput["listEvents"];

export interface RunEventOptions {
  afterSeq?: number;
  signal?: AbortSignal;
}

/** Read all currently acknowledged events after a cursor, in sequence order. */
export async function readRunEvents(
  rpc: Pick<KipivoRpc, "listEvents">,
  runId: string,
  { afterSeq = 0, signal }: RunEventOptions = {},
): Promise<RunEvents> {
  const events: RunEvents = [];
  while (true) {
    signal?.throwIfAborted();
    const page = await rpc.listEvents({ runId, afterSeq }, { signal });
    signal?.throwIfAborted();
    const previous = afterSeq;
    for (const event of page) {
      if (event.seq <= afterSeq) continue;
      events.push(event);
      afterSeq = event.seq;
    }
    if (page.length < eventPageSize) return events;
    if (afterSeq === previous) throw new Error("Run event cursor did not advance");
  }
}

export interface RunUpdate {
  run: Run;
  events: RunEvents;
  afterSeq: number;
}

export interface WatchRunOptions extends RunEventOptions {
  runId: string;
  onUpdate?: (update: RunUpdate) => void;
}

type RunTransport = { rpc: Pick<KipivoRpc, "runs" | "listEvents"> } & Pick<
  ReturnType<typeof createTransport>,
  "openStream"
>;

/** Follow an individual run until it completes or first reaches human review. */
export async function watchRun(
  { rpc, openStream }: RunTransport,
  { runId, afterSeq = 0, onUpdate, signal }: WatchRunOptions,
): Promise<Pick<RunUpdate, "run" | "afterSeq">> {
  const topic = `run:${id.parse(runId)}` as const;
  signal?.throwIfAborted();
  const controller = new AbortController();
  let connected = false;
  let dirty = true;
  let previousStatus: Run["status"] | undefined;
  let wake: (() => void) | undefined;

  function invalidate() {
    dirty = true;
    wake?.();
  }
  function abort() {
    controller.abort(signal?.reason);
    wake?.();
  }
  function waitForChange() {
    return new Promise<void>((resolve) => {
      const timer = connected ? undefined : setTimeout(invalidate, pollIntervalMs);
      wake = () => {
        clearTimeout(timer);
        wake = undefined;
        resolve();
      };
    });
  }

  signal?.addEventListener("abort", abort, { once: true });
  void subscribeToInvalidations(openStream, {
    topics: [topic],
    signal: controller.signal,
    onInvalidate: invalidate,
    onConnect() {
      connected = true;
      invalidate();
    },
    onDisconnect() {
      connected = false;
      wake?.();
    },
  }).catch((error: unknown) => {
    controller.abort(error);
    wake?.();
  });

  try {
    while (true) {
      controller.signal.throwIfAborted();
      if (!dirty) {
        await waitForChange();
        continue;
      }

      dirty = false;
      const run = await rpc.runs.get({ runId }, { signal: controller.signal });
      const events = await readRunEvents(rpc, runId, { afterSeq, signal: controller.signal });
      afterSeq = events.at(-1)?.seq ?? afterSeq;
      if (run.status !== previousStatus || events.length) onUpdate?.({ run, events, afterSeq });
      controller.signal.throwIfAborted();
      previousStatus = run.status;
      if (isTerminal(run.status) || run.status === "awaiting_review") return { run, afterSeq };
    }
  } finally {
    controller.abort();
    signal?.removeEventListener("abort", abort);
  }
}
