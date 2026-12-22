import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { onTestFinished, test } from "vitest";

const entry = fileURLToPath(new URL("../scripts/dev.mjs", import.meta.url));

function complete(response: ServerResponse) {
  const choices = [
    { index: 0, delta: { role: "assistant", content: "finished" }, finish_reason: "stop" },
  ];
  response.writeHead(200, { "content-type": "text/event-stream" });
  response.end("data: " + JSON.stringify({ choices, model: "sample" }) + "\n\ndata: [DONE]\n\n");
}

async function fixture() {
  const home = await mkdtemp(join(tmpdir(), "kipivo-jobs-"));
  await mkdir(join(home, "project"));
  const first = Promise.withResolvers<ServerResponse>();
  let calls = 0;
  const server = createServer((req, response) => {
    req.resume();
    if (++calls === 1) first.resolve(response);
    else complete(response);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const children = new Set<ReturnType<typeof spawn>>();
  function child(args: string[], input = "") {
    const processHandle = spawn(process.execPath, [entry, ...args], {
      cwd: home,
      env: { HOME: home, USERPROFILE: home, SystemRoot: process.env.SystemRoot },
    });
    children.add(processHandle);
    processHandle.once("close", () => children.delete(processHandle));
    processHandle.stdin.end(input);
    return processHandle;
  }
  async function run(args: string[], input?: string) {
    const handle = child(args, input);
    let out = "",
      err = "";
    handle.stdout.on("data", (chunk) => {
      out += chunk;
    });
    handle.stderr.on("data", (chunk) => {
      err += chunk;
    });
    const [code] = await once(handle, "close");
    return { code, out: out.trim(), err: err.trim() };
  }
  onTestFinished(async () => {
    for (const handle of children) handle.kill();
    await run(["service", "stop"]);
    server.closeAllConnections();
    server.close();
    await rm(home, { force: true, recursive: true, maxRetries: 5, retryDelay: 100 });
  });
  const url = "http://127.0.0.1:" + address.port + "/v1";
  const saved = await run([
    "models",
    "add",
    "--name",
    "Local",
    "--model",
    "sample",
    "--base-url",
    url,
  ]);
  assert.equal(saved.code, 0);
  const add = (id: string) =>
    run(["tasks", "add", "--project", "project", "--id", id], "test task");
  const task = (command: string, id: string) => run(["tasks", command, "--id", id]);
  async function foreground() {
    const host = child(["serve"]);
    const closed = once(host, "close");
    const endpoint = join(home, ".kipivo-dev", "tasks-v1", "endpoint");
    for (let i = 0; i < 200 && !(await stat(endpoint).catch(() => null)); i++) await delay(25);
    assert.ok((await stat(endpoint)).isFile());
    return async () => {
      host.kill("SIGKILL");
      await closed;
    };
  }
  return { run, foreground, first: first.promise, add, task, calls: () => calls };
}

test("simultaneous clients launch one service, deduplicate a task and detach", async () => {
  const fixtureData = await fixture();
  const { run, add, task, calls, first } = fixtureData;
  const id = randomUUID();
  const results = await Promise.all([add(id), add(id), add(id)]);
  for (const result of results) assert.deepEqual(result, { code: 0, out: id, err: "" });
  const response = await first;
  assert.equal(calls(), 1);
  const listing = await run(["tasks", "list"]);
  assert.match(listing.out, /running/);
  assert.ok(!listing.out.includes("test task"));
  assert.match((await run(["service", "status", "--profile", "prod"])).out, /stopped/);
  complete(response);
  assert.deepEqual(await task("wait", id), { code: 0, out: "finished", err: "" });
  assert.equal((await task("remove", id)).code, 0);
  assert.equal((await add(id)).code, 1);
  assert.equal((await run(["tasks", "list"])).out, "");
  assert.equal(calls(), 1);
}, 30000);

test("stopping a service interrupts active work and does not revive a canceled timer", async () => {
  const { run, first, task, calls } = await fixture();
  const args = ["tasks", "add", "--project", "project", "--at"];
  for (const invalid of ["0", "2099-01-01T12:00", "2099-02-30T12:00:00Z"]) {
    assert.equal((await run([...args, invalid], "later")).code, 2);
  }
  assert.match((await run(["service", "status"])).out, /stopped/);
  const timer = await run([...args, "2099-01-01T12:00+08:00"], "later");
  assert.equal(timer.code, 0);
  assert.match((await task("show", timer.out)).out, /2099-01-01T04:00:00.000Z/);
  const active = await run(["chat", "--background", "--project", "project"], "now");
  assert.equal(active.code, 0);
  await first;
  assert.equal((await task("cancel", timer.out)).code, 0);
  assert.equal((await run(["service", "stop"])).code, 0);
  assert.match((await run(["service", "status"])).out, /stopped/);
  assert.equal((await run(["service", "start"])).code, 0);
  assert.match((await task("show", active.out)).out, /interrupted/);
  assert.match((await task("show", timer.out)).out, /canceled/);
  assert.equal(calls(), 1);
}, 30000);

test("an explicit stop after a crash keeps queued work offline until a deliberate start", async () => {
  const { run, foreground, first, add, task, calls } = await fixture();
  const crash = await foreground();
  assert.equal((await add(randomUUID())).code, 0);
  await first;
  const queued = randomUUID();
  assert.equal((await add(queued)).code, 0);
  await crash();
  assert.equal((await run(["service", "stop"])).code, 0);
  // Simulate a delayed auto-recovery process which was launched before stop won the lock.
  assert.equal((await run(["serve", "--recover"])).code, 0);
  assert.match((await run(["service", "status"])).out, /stopped/);
  assert.equal((await run(["tasks", "list"])).code, 1);
  assert.equal(calls(), 1);
  assert.equal((await run(["service", "start"])).code, 0);
  assert.equal((await task("wait", queued)).out, "finished");
  assert.equal(calls(), 2);
}, 30000);

test("process death interrupts in-flight work, automatically recovers queued work and requires a deliberate retry", async () => {
  const { run, foreground, first, add, task, calls } = await fixture();
  const crash = await foreground();
  const held = randomUUID();
  assert.equal((await add(held)).code, 0);
  await first;
  const waiting = await run(["chat", "--background", "--project", "project"], "next");
  assert.equal(waiting.code, 0);
  assert.equal(calls(), 1);
  await crash();
  const list = await run(["tasks", "list"]);
  assert.equal(list.code, 0);
  assert.match(list.out, /interrupted/);
  assert.equal((await task("wait", waiting.out)).out, "finished");
  assert.equal(calls(), 2);
  assert.equal((await task("retry", held)).code, 0);
  assert.equal((await task("wait", held)).out, "finished");
  assert.equal(calls(), 3);
  assert.equal((await run(["service", "stop"])).code, 0);
  assert.match((await run(["service", "status"])).out, /stopped/);
  assert.equal((await run(["service", "start"])).code, 0);
  assert.equal((await task("wait", held)).out, "finished");
  assert.equal(calls(), 3);
}, 40000);
