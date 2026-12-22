import assert from "node:assert/strict";
import { once } from "node:events";
import { chmod, lstat, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished, test, vi } from "vitest";
import { location, readKey, socketName } from "./endpoint.js";
import { listen, localRequest, prepareDirectory } from "./index.js";

async function fixture() {
  const profile = await mkdtemp(join(tmpdir(), "kp-"));
  onTestFinished(() => rm(profile, { recursive: true, force: true }));
  return profile;
}
const sync = { owner: "guest", action: { type: "sync", cursor: null } } as const;

test("a clean shutdown stays offline, an orphaned endpoint can restart on sync", async () => {
  const profile = await fixture();
  const launch = vi.fn();
  assert.deepEqual(await localRequest(profile, sync, launch), { type: "offline" });
  assert.equal(launch.mock.calls.length, 0);
  await prepareDirectory(profile);
  const respond = async () => ({ type: "ok" }) as const;
  const stop = await listen(profile, respond);
  const original = await readKey(profile);
  assert.ok(original);
  await stop(false);
  assert.equal(await readKey(profile), original);
  const started = Promise.withResolvers<Awaited<ReturnType<typeof listen>>>();
  const reply = await localRequest(profile, sync, () => {
    void listen(profile, respond).then(started.resolve, started.reject);
  });
  const close = await started.promise;
  try {
    assert.deepEqual(reply, { type: "ok" });
    assert.notEqual(await readKey(profile), original);
  } finally {
    await close(true);
  }
  assert.equal(await readKey(profile), undefined);
  assert.deepEqual(await localRequest(profile, sync, launch), { type: "offline" });
  assert.equal(launch.mock.calls.length, 0);
});

test("simultaneous cold requests elect one launcher and dispose of the launch reservation", async () => {
  const profile = await fixture();
  const started = Promise.withResolvers<Awaited<ReturnType<typeof listen>>>();
  const launch = vi.fn(() => {
    void listen(profile, async () => ({ type: "ok" })).then(started.resolve, started.reject);
  });
  const start = { owner: "guest", action: { type: "start" } } as const;
  const clients = Array.from({ length: 8 }, () => localRequest(profile, start, launch));
  const close = await started.promise;
  try {
    for (const reply of await Promise.all(clients)) assert.deepEqual(reply, { type: "ok" });
    assert.equal(launch.mock.calls.length, 1);
    await assert.rejects(lstat(join(location(profile).dir, "starting")), { code: "ENOENT" });
  } finally {
    await close(true);
  }
});

test("unauthenticated, malformed and oversized frames never dispatch", async () => {
  const profile = await fixture();
  await prepareDirectory(profile);
  const called = vi.fn(async () => ({ type: "ok" }) as const);
  const close = await listen(profile, called);
  try {
    const key = await readKey(profile);
    assert.ok(key);
    const valid = { version: 1, key, ...sync };
    for (const packet of [
      { ...valid, key: "0".repeat(64) },
      { ...valid, owner: "invalid" },
      { ...valid, action: { type: "start", command: "extra" } },
      { ...valid, version: 2 },
      { ...valid, extra: "x".repeat(256 * 1024) },
    ]) {
      const socket = createConnection(socketName(profile, key));
      socket.on("error", () => {});
      const closed = new Promise<void>((resolve) => socket.once("close", () => resolve()));
      await once(socket, "connect");
      socket.write(JSON.stringify(packet) + "\n");
      socket.resume();
      await closed;
    }
    assert.equal(called.mock.calls.length, 0);
    assert.deepEqual(await localRequest(profile, sync, () => assert.fail()), { type: "ok" });
    assert.equal(called.mock.calls.length, 1);
  } finally {
    await close(true);
  }
});

test.skipIf(process.platform === "win32")(
  "directories and endpoint files must be private and cannot be links",
  async () => {
    const profile = await fixture();
    const { dir, marker } = location(profile);
    await mkdir(dir, { mode: 0o700 });
    await chmod(dir, 0o755);
    await assert.rejects(prepareDirectory(profile));
    await chmod(dir, 0o700);
    await writeFile(marker, "a".repeat(64), { mode: 0o600 });
    assert.equal((await lstat(marker)).mode & 0o777, 0o600);
    await chmod(marker, 0o644);
    await assert.rejects(readKey(profile));
    await rm(marker);
    const other = join(profile, "file");
    await writeFile(other, "b".repeat(64), { mode: 0o600 });
    await symlink(other, marker);
    await assert.rejects(readKey(profile));
    await rm(dir, { recursive: true });
    await symlink(profile, dir);
    await assert.rejects(prepareDirectory(profile));
  },
);
