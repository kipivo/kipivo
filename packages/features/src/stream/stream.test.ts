import assert from "node:assert/strict";
import test from "node:test";
import {
  appendBoundedPty,
  createStreamBatcher,
  formatPtyScreenLines,
  resolveChunkPtyId,
  resolveChunkRunId,
} from "./index.js";

test("appendBoundedPty keeps the trailing window within maxChars", () => {
  assert.equal(appendBoundedPty("abc", "def", 10), "abcdef");
  assert.equal(appendBoundedPty("abcdef", "ghij", 6), "efghij");
  assert.equal(appendBoundedPty("abc", "", 6), "abc");
});

test("formatPtyScreenLines bounds multiline snapshots to trailing lines", () => {
  assert.deepEqual(formatPtyScreenLines("a\nb\nc\nd", 2), ["c", "d"]);
  assert.deepEqual(formatPtyScreenLines("a\r\nb", 5), ["a", "b"]);
});

test("resolveChunkRunId and resolveChunkPtyId resolve envelope and streamId prefixes", () => {
  assert.equal(resolveChunkRunId({ runId: "run_1" }, "fallback"), "run_1");
  assert.equal(resolveChunkRunId({ streamId: "run:run_2" }, "fallback"), "run_2");
  assert.equal(resolveChunkRunId({}, "fallback"), "fallback");

  assert.equal(resolveChunkPtyId({ payload: { ptyId: "pty_1" } }, "fb"), "pty_1");
  assert.equal(resolveChunkPtyId({ streamId: "pty:pty_2" }, "fb"), "pty_2");
  assert.equal(resolveChunkPtyId({}, "fb"), "fb");
});

test("createStreamBatcher coalesces token and PTY deltas per flush", () => {
  const flushes: Array<{ tokens: Record<string, string>; pty: Record<string, string> }> = [];
  const batcher = createStreamBatcher((batch) => {
    flushes.push({
      tokens: Object.fromEntries(batch.tokenDeltasByRun),
      pty: Object.fromEntries(batch.ptyDeltasById),
    });
  }, 500);

  batcher.pushToken("r1", "hel");
  batcher.pushToken("r1", "lo");
  batcher.pushPty("p1", "$ ");
  batcher.pushPty("p1", "ls\n");
  batcher.flush();
  batcher.dispose();

  assert.deepEqual(flushes, [{ tokens: { r1: "hello" }, pty: { p1: "$ ls\n" } }]);
});
