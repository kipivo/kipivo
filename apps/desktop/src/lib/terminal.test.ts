import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { test, vi } from "vitest";
import { connectTerminal, type terminal } from "./terminal.ts";

const size = { cols: 80, rows: 24 };

function setup() {
  const output = Promise.withResolvers<number[]>();
  const host = {
    open: vi.fn(async () => 7),
    read: vi.fn(async () => output.promise),
    write: vi.fn(async (_id: number, _data: number[]) => null),
    resize: vi.fn(async () => null),
    close: vi.fn(async () => true),
  } satisfies typeof terminal;
  const screen = { render: vi.fn(async (_data: Uint8Array) => {}), ended: vi.fn() };
  return { host, screen, output, connect: () => connectTerminal(size, screen, host) };
}

test("opening on demand skips effect replays and reaps a late shell without sending input", async () => {
  const { host, screen, connect } = setup();
  connect().dispose();
  await setImmediate();
  assert.equal(host.open.mock.calls.length, 0);
  const pending = Promise.withResolvers<number>();
  host.open.mockReturnValueOnce(pending.promise);
  const term = connect();
  term.write("never sent");
  await setImmediate();
  term.dispose();
  pending.resolve(9);
  await setImmediate();
  assert.deepEqual(host.open.mock.calls, [[size]]);
  assert.deepEqual(host.close.mock.calls, [[9]]);
  assert.deepEqual(host.write.mock.calls, []);
  assert.deepEqual(host.read.mock.calls, []);
  assert.deepEqual(screen.ended.mock.calls, []);
});

test("the renderer controls read pressure and EOF closes just this shell once", async () => {
  const { host, screen, connect } = setup();
  const frame = Promise.withResolvers<void>();
  screen.render.mockReturnValueOnce(frame.promise);
  host.read
    .mockResolvedValueOnce([0, 27, 228])
    .mockResolvedValueOnce([189, 160])
    .mockResolvedValueOnce([]);
  const term = connect();
  await setImmediate();
  assert.deepEqual(host.read.mock.calls, [[7]]);
  frame.resolve();
  await setImmediate();
  assert.deepEqual(
    screen.render.mock.calls.map(([data]) => Array.from(data)),
    [
      [0, 27, 228],
      [189, 160],
    ],
  );
  assert.deepEqual(screen.ended.mock.calls, [[undefined]]);
  term.dispose();
  assert.deepEqual(host.close.mock.calls, [[7]]);
});

test("serialized writes split large pastes by bytes without inserting newlines or corrupting binary input", async () => {
  const { host, connect } = setup();
  const first = Promise.withResolvers<null>();
  host.write.mockReturnValueOnce(first.promise);
  const term = connect();
  const text = "a".repeat(16383) + "你\x1b[A\0";
  term.write(text);
  term.binary("\x80\xff");
  term.write("\x03");
  const event = { cols: 90, rows: 30, colsChanged: true, rowsChanged: true };
  term.resize(event);
  await setImmediate();
  assert.equal(host.write.mock.calls.length, 1);
  first.resolve(null);
  await setImmediate();
  const writes = host.write.mock.calls;
  assert.deepEqual(
    writes.map(([id, bytes]) => [id, bytes.length]),
    [
      [7, 16384],
      [7, 6],
      [7, 2],
      [7, 1],
    ],
  );
  assert.deepEqual(
    writes.flatMap(([, bytes]) => bytes),
    [...new TextEncoder().encode(text), 128, 255, 3],
  );
  assert.deepEqual(host.resize.mock.calls, [[7, { cols: 90, rows: 30 }]]);
  term.dispose();
});

test("closing interrupts outstanding I/O and discards late output and queued paste chunks", async () => {
  const { host, screen, output, connect } = setup();
  const first = Promise.withResolvers<null>();
  host.write.mockReturnValueOnce(first.promise);
  const term = connect();
  term.write("x".repeat(20000));
  await setImmediate();
  term.dispose();
  await setImmediate();
  assert.deepEqual(host.close.mock.calls, [[7]]);
  first.resolve(null);
  output.resolve([7]);
  await setImmediate();
  assert.equal(host.write.mock.calls.length, 1);
  assert.deepEqual(screen.render.mock.calls, []);
  assert.deepEqual(screen.ended.mock.calls, []);
});

test("all failing operations stop the session and surface just one error", async () => {
  for (const operation of ["open", "read", "write", "resize"] as const) {
    const { host, screen, connect } = setup();
    host[operation].mockRejectedValueOnce("TERMINAL_UNAVAILABLE");
    const term = connect();
    term.write("x");
    term.resize(size);
    await setImmediate();
    assert.deepEqual(screen.ended.mock.calls, [["TERMINAL_UNAVAILABLE"]]);
    assert.deepEqual(host.close.mock.calls, operation === "open" ? [] : [[7]]);
  }
});
