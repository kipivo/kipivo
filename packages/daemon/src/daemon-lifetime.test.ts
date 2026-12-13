import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DaemonLifetime } from "./daemon-lifetime.js";
import { startDaemon } from "./server.js";

test("shutdown drains resources once in reverse order even when one fails", async () => {
  const lifetime = new DaemonLifetime();
  const order: string[] = [];
  lifetime.defer(() => {
    order.push("release");
  });
  lifetime.defer(() => {
    order.push("storage");
    throw new Error("fixture");
  });
  lifetime.defer(async (reason) => {
    await Promise.resolve();
    order.push(reason);
  });
  const pending = lifetime.stop("finish");
  assert.ok(lifetime.stopped);
  assert.equal(lifetime.stop("again"), pending);
  await assert.rejects(pending, AggregateError);
  assert.deepEqual(order, ["finish", "storage", "release"]);
});

test("failed listen releases the host, and concurrent stops wait for discovery cleanup", async (t) => {
  const stateDir = mkdtempSync(join(tmpdir(), "kp-start-"));
  t.after(() => rmSync(stateDir, { recursive: true, force: true }));
  const info = join(stateDir, "run", "core.json");
  // Use a path without a parent directory so failure occurs after service creation.
  const socketPath =
    process.platform === "win32" ? "bad\0socket" : join(stateDir, "missing", "core.sock");
  await assert.rejects(startDaemon({ stateDir, socketPath }));
  assert.equal(existsSync(info), false);
  const daemon = await startDaemon({ stateDir });
  assert.ok(existsSync(info));
  await Promise.all([daemon.stop(), daemon.stop()]);
  assert.equal(existsSync(info), false);
  const again = await startDaemon({ stateDir });
  await again.stop();
});
