import { randomUUID } from "node:crypto";
import { profileDirectory, type Profile } from "@kipivo/agent/local";
import { canStop, createQueue } from "@kipivo/core";
import { clearOrphan, hasEndpoint, listen, prepareDirectory } from "@kipivo/link";
import type { Response } from "@kipivo/protocol/tasks";
import { execution } from "./execution.ts";
import { openStore } from "./store.ts";

// A stop after a crash must disarm recovery without briefly starting queued jobs.
export async function stopOrphan(profile: Profile, owner: string): Promise<Response> {
  const root = profileDirectory(profile);
  const store = openStore(await prepareDirectory(root));
  try {
    if (!canStop(store, owner)) return { type: "error", reason: "busy" };
    await clearOrphan(root);
    return { type: "ok" };
  } finally {
    store.close();
  }
}

export async function startService(profile: Profile, recover = false) {
  const root = profileDirectory(profile);
  const store = openStore(await prepareDirectory(root));
  const finished = Promise.withResolvers<boolean>();
  let queue: ReturnType<typeof createQueue> | undefined;
  let close: Awaited<ReturnType<typeof listen>> | undefined;
  let stopping = false;
  let pending = Promise.resolve();

  async function stop(clean: boolean) {
    if (stopping) return;
    stopping = true;
    try {
      queue?.shutdown();
    } catch {
      clean = false;
    }
    try {
      await close?.(clean);
    } catch {
      clean = false;
    } finally {
      store.close();
      finished.resolve(clean);
    }
  }
  function fatal() {
    void stop(false);
  }
  const service = { done: finished.promise, stop: () => stop(true) };
  try {
    // A deliberate stop can win the lock while a client's recovery process is
    // launching. Check the marker again with exclusive ownership before pumping.
    if (recover && !(await hasEndpoint(root))) {
      await stop(true);
      return service;
    }
    close = await listen(root, (owner, action) => {
      // Installation, scheduling and cancellation must be serialized even if an
      // operation needs to validate a profile or directory asynchronously.
      const response = pending.then(async (): Promise<Response> => {
        if (stopping || !queue) return { type: "error", reason: "unavailable" };
        const reply = await queue.dispatch(owner, action);
        if (action.type === "stop" && reply.type === "ok") void stop(true);
        return reply;
      });
      pending = response.then(() => {}, fatal);
      return response;
    });
    queue = createQueue({
      ...execution(profile),
      store,
      epoch: randomUUID(),
      fatal,
      clock: {
        now: Date.now,
        schedule(delay, callback) {
          const timer = setTimeout(() => {
            try {
              callback();
            } catch {
              fatal();
            }
          }, delay);
          return () => clearTimeout(timer);
        },
      },
    });
    return service;
  } catch (error) {
    await stop(false);
    throw error;
  }
}

// Both executable entry points have the same signal and credential policy.
export async function serve(profile: Profile, recover: boolean) {
  for (const name of Object.keys(process.env)) {
    if (/^OPENAI_/i.test(name)) delete process.env[name];
  }
  const service = await startService(profile, recover);
  const stop = () => void service.stop();
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  try {
    if (!(await service.done)) throw new Error("Service unavailable");
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}
