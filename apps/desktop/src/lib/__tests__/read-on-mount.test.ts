import { expect, test, vi } from "vitest";
import { readOnMount } from "../read-on-mount";

test("a discarded mount makes no native call", async () => {
  const read = vi.fn(async () => 42);
  const accept = vi.fn();
  readOnMount(read, accept)();
  const cleanup = readOnMount(read, accept);
  await Promise.resolve();
  await Promise.resolve();
  expect(read).toHaveBeenCalledTimes(1);
  expect(accept).toHaveBeenCalledExactlyOnceWith(42);
  cleanup();
});

test.each(["resolve", "reject"] as const)(
  "ignore a late %s after changing selection",
  async (outcome) => {
    const pending = Promise.withResolvers<number>();
    const accept = vi.fn();
    const failed = vi.fn();
    const read = vi.fn((_signal: AbortSignal) => pending.promise);
    const cleanup = readOnMount(read, accept, failed);
    await Promise.resolve();
    const signal = read.mock.calls[0]![0];
    expect(signal.aborted).toBe(false);
    cleanup();
    expect(signal.aborted).toBe(true);
    if (outcome === "resolve") pending.resolve(1);
    else pending.reject(new Error("stale"));
    await Promise.resolve();
    expect(accept).not.toHaveBeenCalled();
    expect(failed).not.toHaveBeenCalled();
  },
);

test("a live read reports bridge failures", async () => {
  const failed = vi.fn();
  const error = new Error("unavailable");
  const cleanup = readOnMount(() => Promise.reject(error), vi.fn(), failed);
  await Promise.resolve();
  await Promise.resolve();
  expect(failed).toHaveBeenCalledExactlyOnceWith(error);
  cleanup();
});
