import { afterEach, expect, test, vi } from "vitest";
import {
  cancelGrace,
  createTurnLifecycle,
  maxReplyLength,
  promptTimeout,
  startTimeout,
} from "./interactive.js";

afterEach(() => {
  vi.useRealTimers();
});

test("createTurnLifecycle transitions start, prompt and cancel timers and ignores re-arms after clear", () => {
  vi.useFakeTimers();
  const onTimeout = vi.fn();
  const onCancel = vi.fn();

  const lifecycle = createTurnLifecycle(onTimeout, onCancel);
  vi.advanceTimersByTime(startTimeout - 1);
  expect(onTimeout).not.toHaveBeenCalled();

  lifecycle.armPrompt();
  vi.advanceTimersByTime(startTimeout + 10);
  expect(onTimeout).not.toHaveBeenCalled();

  vi.advanceTimersByTime(promptTimeout - startTimeout - 10);
  expect(onTimeout).toHaveBeenCalledTimes(1);

  lifecycle.armCancel();
  vi.advanceTimersByTime(cancelGrace - 1);
  expect(onCancel).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(onCancel).toHaveBeenCalledTimes(1);

  lifecycle.clear();
  lifecycle.armPrompt();
  lifecycle.armCancel();
  vi.advanceTimersByTime(promptTimeout + cancelGrace);
  expect(onTimeout).toHaveBeenCalledTimes(1);
  expect(onCancel).toHaveBeenCalledTimes(1);
});

test("createTurnLifecycle enforces cumulative reply size limit", () => {
  const lifecycle = createTurnLifecycle(vi.fn(), vi.fn());
  try {
    expect(lifecycle.addSize(maxReplyLength)).toBe(true);
    expect(lifecycle.addSize(1)).toBe(false);
  } finally {
    lifecycle.clear();
  }
});
