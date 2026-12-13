import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { fork, execFileSync, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { startDaemon } from "../../packages/daemon/dist/index.js";

const runnerBinaryPath = path.resolve("target/debug/kipivod");
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-runtime-"));
  const project = path.join(dir, "project"),
    stateDir = path.join(dir, "state");
  fs.mkdirSync(project);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  return { project, options: { stateDir, runnerBinaryPath, maxConcurrency: 1 } };
}
function command(daemon, workspaceId, body, commandId = randomUUID()) {
  return daemon.engine.executeCommand({
    v: 1,
    workspaceId,
    clientKind: "local",
    deviceId: "fixture",
    issuedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 60000).toISOString(),
    nonce: randomUUID(),
    commandId,
    body,
  });
}
async function until(read) {
  for (let i = 0; i < 250; i++) {
    const result = await read();
    if (result) return result;
    await delay(20);
  }
  assert.fail("condition was not met");
}
test(
  "Host lease excludes a second Core and a real crash preserves the Runner, PTY and pending operation boundary",
  { skip: process.platform === "win32", timeout: 20000 },
  async (t) => {
    const { project, options } = fixture(t);
    const child = fork(
      new URL("./runtime-crash.mjs", import.meta.url),
      [options.stateDir, runnerBinaryPath, project],
      { execArgv: [], timeout: 12000 },
    );
    const exited = once(child, "exit");
    const pid = () =>
      JSON.parse(fs.readFileSync(path.join(options.stateDir, "runner/run/runner.json"), "utf8"))
        .pid;
    let daemon;
    try {
      const [ids] = await Promise.race([once(child, "message"), exited]);
      assert.ok(ids?.ptyId);
      const before = pid();
      await assert.rejects(startDaemon(options), /KIPIVO_HOST_BUSY/);
      assert.ok(fs.existsSync(path.join(options.stateDir, "run/core.json")));
      child.send("crash");
      assert.equal((await exited)[0], 73);
      daemon = await startDaemon(options);
      assert.equal(pid(), before);
      const { workspaceId, ptyId, taskId, runId, marker } = ids;
      assert.equal(daemon.storage.runs.get(runId).status, "unknown");
      assert.equal(await daemon.engine.flushOutbox(), 0);
      assert.equal(daemon.storage.diagnostics.stats().outboxByStatus.dispatched, 0);
      assert.match(
        daemon.engine.getLatestPtySnapshot(ptyId).screenText,
        new RegExp("terminal_" + marker),
      );
      const send = async (body) => {
        const result = command(daemon, workspaceId, body);
        assert.ok(result.ok);
        await daemon.engine.flushOutbox();
        return result.data;
      };
      await send({
        type: "pty.write",
        ptyId,
        dataBase64: Buffer.from("ping\n").toString("base64"),
      });
      await until(async () => {
        await send({ type: "pty.snapshot", ptyId });
        return daemon.engine
          .getLatestPtySnapshot(ptyId)
          ?.screenText.includes("resumed_" + marker + "_ping");
      });
      const next = await send({ type: "run.start", taskId, mode: "worktree_only" });
      await until(() => daemon.storage.runs.get(next.runId).status === "running");
      await daemon.stop();
      assert.throws(() => process.kill(before, 0), { code: "ESRCH" });
      await until(() => {
        try {
          process.kill(Number(marker), 0);
          return false;
        } catch {
          return true;
        }
      });
    } finally {
      if (child.connected) child.kill();
      await exited;
      daemon ??= await startDaemon(options);
      await daemon.stop();
    }
  },
);

test(
  "Checkpoint receipt is unique, survives restart, restores and forks from real Git",
  { timeout: 20000 },
  async (t) => {
    const { project, options } = fixture(t);
    const git = (...args) => execFileSync("git", args, { cwd: project, stdio: "ignore" });
    git("init", "-q");
    git("config", "maintenance.auto", "false");
    git(
      "-c",
      "user.name=Kipivo",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "--allow-empty",
      "-qm",
      "initial",
    );
    const harness = {
      name: "fixture",
      async runSession(ctx) {
        if (!ctx.run.parentRunId) {
          const call = (toolName, args) => ctx.executeTool({ toolName, arguments: args });
          assert.ok((await call("write", { path: "marker", content: "checkpoint" })).ok);
          const point = await call("checkpoint_create", { message: "fixture" });
          assert.ok(JSON.parse(point.outputJson).checkpointId);
          assert.equal(
            JSON.parse((await call("checkpoint_create", {})).outputJson).committed,
            false,
          );
          assert.ok((await call("write", { path: "marker", content: "later" })).ok);
        }
        return { summary: "done" };
      },
    };
    let daemon = await startDaemon({ ...options, harness });
    try {
      const { id: ws } = daemon.engine.createWorkspace("Checkpoint test");
      const { id: projectId } = daemon.engine.registerProject({
        workspaceId: ws,
        kind: "git",
        name: "fixture",
        rootPath: project,
      });
      const task = { type: "task.create", projectId, prompt: "Fixture" };
      const id = randomUUID();
      const seen = [];
      daemon.engine.onWorkspaceEvent((e) => seen.push(e.kind));
      assert.throws(
        () =>
          daemon.engine.commitCommands((execute) => {
            execute({
              v: 1,
              workspaceId: ws,
              clientKind: "local",
              deviceId: "fixture",
              issuedAt: new Date().toISOString(),
              expiresAt: new Date(Date.now() + 60000).toISOString(),
              nonce: randomUUID(),
              commandId: id,
              body: task,
            });
            throw Error("link failed");
          }),
        /link failed/,
      );
      assert.equal(daemon.storage.tasks.list(ws).length, 0);
      assert.deepEqual(seen, []);
      const one = command(daemon, ws, task, id);
      assert.equal(one.replayed, false);
      assert.equal(command(daemon, ws, task, id).replayed, true);
      assert.equal(
        command(daemon, ws, { ...task, prompt: "Different" }, id).code,
        "REPLAY_DETECTED",
      );
      const run = async (body) => {
        const res = command(daemon, ws, body);
        assert.ok(res.ok);
        await daemon.engine.flushOutbox();
        return until(() => {
          const current = daemon.storage.runs.get(res.data.runId);
          return current.status === "succeeded" && current;
        });
      };
      const parent = await run({ type: "run.start", taskId: one.data.taskId });
      assert.equal(seen.filter((k) => k === "checkpoint.created").length, 1);
      await daemon.stop();
      daemon = await startDaemon({ ...options, harness });
      const points = daemon.storage.checkpoints.list(ws);
      assert.equal(points.length, 1);
      const cp = points[0];
      const read = (r) => fs.readFileSync(path.join(r.worktreePath, "marker"), "utf8");
      assert.equal(read(parent), "later");
      const restored = command(daemon, ws, {
        type: "checkpoint.restore",
        runId: parent.id,
        checkpointId: cp.id,
      });
      assert.ok(restored.ok);
      await daemon.engine.flushOutbox();
      await until(() =>
        daemon.storage.events
          .listAfter({ workspaceId: ws, afterSeq: 0 })
          .some((e) => e.kind === "checkpoint.restored"),
      );
      assert.equal(read(parent), "checkpoint");
      const forked = await run({ type: "run.fork", parentRunId: parent.id, checkpointId: cp.id });
      assert.equal(forked.baseSha, cp.commitSha);
      assert.equal(read(forked), "checkpoint");
    } finally {
      await daemon.stop();
    }
  },
);

test(
  "Runner services control messages during ordinary shell execution and enforces timeout",
  { skip: process.platform === "win32", timeout: 10000 },
  async (t) => {
    const { project, options } = fixture(t);
    const child = spawn(runnerBinaryPath, ["--stdio", "--state-dir", options.stateDir]);
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    const next = async () => JSON.parse((await lines.next()).value);
    const executionId = "exec_fixture";
    const send = (msg) => child.stdin.write(JSON.stringify({ executionId, ...msg }) + "\n");
    try {
      assert.equal((await next()).type, "runner.hello");
      send({
        type: "execution.start",
        workspaceId: "ws",
        runId: "run",
        projectKind: "directory",
        rootPath: project,
        executorMode: "api",
      });
      assert.equal((await next()).type, "execution.accepted");
      const shell = (callId, timeoutMs) =>
        send({
          type: "tool.exec",
          toolName: "bash",
          callId,
          timeoutMs,
          argumentsJson: JSON.stringify({ cmd: "sleep 5" }),
        });
      shell("one", 100);
      const timed = await next();
      assert.equal(timed.ok, false);
      assert.match(timed.outputJson, /timed out/);
      shell("two", 10000);
      send({ type: "execution.reconcile", executionIds: [executionId] });
      assert.equal((await next()).type, "execution.reconcile.result");
      send({ type: "execution.cancel" });
      assert.equal((await next()).ok, false);
      assert.equal((await next()).outcome, "cancelled");
    } finally {
      child.stdin.end();
      if (child.exitCode === null) await once(child, "exit");
    }
  },
);

test(
  "Runner process loss replaces the endpoint, expires the old terminal and allows new work",
  { skip: process.platform === "win32", timeout: 20000 },
  async (t) => {
    const { project, options } = fixture(t);
    const daemon = await startDaemon(options);
    const pid = () =>
      JSON.parse(fs.readFileSync(path.join(options.stateDir, "runner/run/runner.json"), "utf8"))
        .pid;
    try {
      const { id: ws } = daemon.engine.createWorkspace("Runner loss");
      const { id: projectId } = daemon.engine.registerProject({
        workspaceId: ws,
        kind: "directory",
        name: "project",
        rootPath: project,
      });
      const open = async () => {
        const result = command(daemon, ws, {
          type: "pty.open",
          projectId,
          owner: "human",
          cols: 80,
          rows: 24,
          command: ["/bin/sh"],
        });
        assert.ok(result.ok);
        await daemon.engine.flushOutbox();
        return result.data.ptyId;
      };
      const old = await open();
      assert.deepEqual(daemon.storage.ptys.listProjectTerminals({ workspaceId: ws, projectId }), [
        old,
      ]);
      const original = pid();
      process.kill(original, "SIGKILL");
      await until(() => !daemon.storage.ptys.get(old).active);
      assert.notEqual(pid(), original);
      const current = await open();
      assert.notEqual(current, old);
      assert.deepEqual(daemon.storage.ptys.listProjectTerminals({ workspaceId: ws, projectId }), [
        current,
      ]);
      assert.deepEqual(
        daemon.storage.ptys.listProjectTerminals({ workspaceId: "elsewhere", projectId }),
        [],
      );
    } finally {
      await daemon.stop();
    }
  },
);
