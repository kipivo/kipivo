import assert from "node:assert/strict";
import { once } from "node:events";
import { execFileSync, fork } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { userStateDir } from "../../apps/cli/dist/commands/auth.js";
import { runCli } from "../../apps/cli/dist/cli-runner.js";
import { createLocalUdsClient, readDaemonDiscovery } from "../../apps/cli/dist/uds-client.js";
import { startDaemon } from "../../packages/daemon/dist/index.js";

async function until(read, predicate) {
  const end = Date.now() + 10000;
  do {
    const result = await read();
    if (predicate(result)) return result;
    await delay(25);
  } while (Date.now() < end);
  assert.fail("Condition did not become true: " + predicate.toString());
}

test("Signed-in CLI runs offline against a single-slot Rust Runner, reviews, checks and merges", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kp-it-"));
  const repo = path.join(root, "repo"),
    base = path.join(root, "state"),
    stateDir = userStateDir(base, "local-test");
  fs.mkdirSync(repo);
  const git = (...args) =>
    execFileSync(
      "git",
      ["-c", "user.name=Local Test", "-c", "user.email=local@example.org", ...args],
      { cwd: repo, stdio: "pipe" },
    );
  git("init", "-b", "main");
  fs.writeFileSync(
    path.join(repo, ".kipivo.toml"),
    '[checks]\ncommands = ["test -f result.txt"]\n',
  );
  git("add", "-A");
  git("commit", "-m", "initial");
  let calls = 0;
  const options = {
    stateDir,
    maxConcurrency: 1,
    approvalTtlMs: 1500,
    runnerBinaryPath: path.resolve("target/debug/kipivod"),
    harness: {
      name: "deterministic",
      async runSession(ctx) {
        calls++;
        assert.equal(ctx.modelProfile, "test-profile");
        if (ctx.task.prompt === "before-claim") return { summary: "recovered" };
        if (ctx.task.prompt === "error") throw new Error("simulated failure");
        if (ctx.task.prompt.startsWith("preview-")) {
          const edited = ctx.task.prompt === "preview-edit";
          const result = await ctx.executeTool({
            toolName: edited ? "edit" : "write",
            targetPath: "SOUL.md",
            arguments: edited
              ? { path: "SOUL.md", target: "initial", replacement: "approved" }
              : { path: "SOUL.md", content: "proposed" },
          });
          return { summary: result.ok ? "written" : "blocked" };
        }
        const response = await ctx.executeTool({
          toolName: "bash",
          arguments: { cmd: "printf reviewed > result.txt" },
        });
        return { summary: response.ok ? "written" : "declined" };
      },
    },
  };
  let daemon = await startDaemon(options);
  t.after(async () => {
    await daemon.stop();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });
  let online = true;
  const authHooks = {
    openBrowser(url) {
      const auth = new URL(url);
      const callback = new URL(auth.searchParams.get("redirect_uri"));
      callback.searchParams.set("code", "test_callback");
      callback.searchParams.set("state", auth.searchParams.get("state"));
      void fetch(callback);
    },
    async fetchImpl(url) {
      if (!online) throw new Error("offline");
      assert.ok(url.endsWith("/api/auth/native/exchange"));
      return Response.json({
        user: { id: "local-test" },
        accessToken: crypto.randomUUID(),
        expiresAt: new Date(Date.now() + 60000).toISOString(),
      });
    },
  };
  async function cli(...args) {
    let out = "";
    await runCli([...args, "--state-dir", base], {
      stdout: (line) => (out += line),
      stderr: () => {},
      authHooks,
    });
    return JSON.parse(out);
  }
  await assert.rejects(cli("workspaces"), /auth login/);
  await cli("auth", "login");
  online = false;
  const ws = (await cli("workspaces", "create", "--name", "Offline")).id;
  const scope = ["--workspace", ws];
  const project = await cli("projects", "register", ...scope, "--name", "Test", "--root", repo);
  const submit = async (prompt) => {
    const result = await cli(
      "run",
      ...scope,
      "--project",
      project.id,
      "--model",
      "test-profile",
      "--prompt",
      prompt,
    );
    assert.ok(result.run.ok);
    return result.run.data.runId;
  };
  const load = async (id) => (await cli("run", "list", ...scope)).find((r) => r.id === id);
  const pending = (id) =>
    until(
      async () =>
        (await cli("approval", "list", ...scope)).find(
          (a) => a.runId === id && a.status === "pending",
        ),
      Boolean,
    );
  const respond = async (id, decision) => {
    const a = await pending(id);
    assert.ok(
      (
        await cli(
          "approval",
          "respond",
          ...scope,
          "--approval",
          a.id,
          "--digest",
          a.digest,
          "--decision",
          decision,
        )
      ).ok,
    );
  };
  const failed = await submit("error");
  await until(
    () => load(failed),
    (r) => r.status === "failed",
  );
  const timeout = await submit("timeout");
  await until(
    () => load(timeout),
    (r) => r.status === "failed" && r.summary === "Approval timed out",
  );
  const cancelled = await submit("cancel");
  await pending(cancelled);
  await cli("run", "cancel", ...scope, "--run", cancelled);
  await until(
    () => load(cancelled),
    (r) => r.status === "cancelled",
  );
  const denied = await submit("deny");
  await respond(denied, "deny");
  await until(
    () => load(denied),
    (r) => r.status === "succeeded",
  );
  const actions = (id, verb, ...flags) => cli("run", verb, ...scope, "--run", id, ...flags);
  const check = async (id, review, status) => {
    const res = await actions(id, "check", "--digest", review.digest);
    assert.ok(res.ok);
    await until(
      () => load(id),
      (r) => r.lastCheck?.checkId === res.data.checkId && r.lastCheck.status === status,
    );
  };
  const merge = (id, review) =>
    actions(
      id,
      "merge",
      "--strategy",
      "squash",
      "--expected-head",
      review.expectedHeadSha,
      "--digest",
      review.digest,
    );
  const empty = await actions(denied, "diff");
  assert.equal(empty.diff, "");
  await check(denied, empty, "failed");
  assert.equal((await merge(denied, empty)).ok, false);

  const id = await submit("allow");
  await respond(id, "allow");
  const succeeded = await until(
    () => load(id),
    (r) => r.status === "succeeded",
  );
  assert.ok(succeeded.baseSha);
  assert.equal(succeeded.retryBlocked, true);
  const review = await actions(id, "diff");
  assert.match(review.diff, /new file mode/);
  assert.match(review.diff, /result.txt/);
  // Stop after recording a check but before the Runner receives it.
  const command = (clientKind, body) =>
    daemon.engine.executeCommand({
      v: 1,
      clientKind,
      deviceId: "test-device",
      workspaceId: ws,
      commandId: crypto.randomUUID(),
      nonce: crypto.randomUUID(),
      issuedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60000).toISOString(),
      body,
    });
  const interruptedCheck = command("local", {
    type: "check.run",
    runId: id,
    digest: review.digest,
  });
  assert.ok(interruptedCheck.ok);
  assert.equal((await load(id)).lastCheck.status, "running");
  await daemon.stop();
  daemon = await startDaemon(options);
  assert.deepEqual(await actions(id, "diff"), review);
  assert.equal((await load(id)).lastCheck.status, "failed");
  assert.equal(await daemon.engine.flushOutbox(), 0);
  await check(id, review, "passed");
  const remoteMerge = command("remote", {
    type: "merge.execute",
    runId: id,
    strategy: "squash",
    expectedHeadSha: review.expectedHeadSha,
    digest: review.digest,
  });
  assert.equal(remoteMerge.code, "UNAUTHORIZED_SCOPE");
  const target = path.join(repo, "result.txt");
  const workFile = path.join(succeeded.worktreePath, "result.txt");
  const rejectStale = async () => {
    const previous = (await cli("events", ...scope, "--limit", "100")).length;
    await merge(id, review);
    await until(
      () => cli("events", ...scope, "--limit", "100"),
      (list) => list.slice(previous).some((e) => e.kind === "merge.failed"),
    );
    assert.equal(fs.existsSync(target), false);
  };
  fs.writeFileSync(workFile, "changed");
  await rejectStale();
  fs.writeFileSync(workFile, "reviewed");
  git("commit", "--allow-empty", "-m", "target advanced");
  await rejectStale();
  const fresh = await actions(id, "diff");
  assert.notEqual(fresh.expectedHeadSha, review.expectedHeadSha);
  assert.ok((await merge(id, fresh)).ok);
  await until(
    () => load(id),
    (r) => r.status === "merged",
  );
  assert.equal(fs.readFileSync(target, "utf8"), "reviewed");
  assert.equal(calls, 5);
  const rpc = createLocalUdsClient(readDaemonDiscovery(stateDir));
  const cmd = {
    v: 1,
    commandId: "cmd_replay_test",
    clientKind: "local",
    deviceId: "local-test",
    workspaceId: ws,
    issuedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 60000).toISOString(),
    nonce: "nonce_replay_once",
    body: { type: "run.start", taskId: (await load(failed)).taskId },
  };
  const [first, second] = await Promise.all([rpc.commands.execute(cmd), rpc.commands.execute(cmd)]);
  assert.equal(first.data.runId, second.data.runId);
  await until(
    () => load(first.data.runId),
    (r) => r.status === "failed",
  );
  assert.equal(calls, 6);
  await daemon.stop();
  daemon = await startDaemon(options);
  assert.equal((await load(id)).status, "merged");
  assert.equal(calls, 6);
  git("rm", ".kipivo.toml");
  git("commit", "-m", "no configured checks");
  const unconfigured = await submit("no check configuration");
  await respond(unconfigured, "deny");
  await until(
    () => load(unconfigured),
    (r) => r.status === "succeeded",
  );
  const unchecked = await actions(unconfigured, "diff");
  assert.equal((await merge(unconfigured, unchecked)).ok, false);
  await check(unconfigured, unchecked, "unconfigured");

  const interrupted = await submit("interrupt");
  const oldApproval = await pending(interrupted);
  await daemon.stop();
  daemon = await startDaemon(options);
  await until(
    () => load(interrupted),
    (r) => r.status === "interrupted",
  );
  const approvals = await cli("approval", "list", ...scope);
  assert.equal(approvals.find((a) => a.id === oldApproval.id).status, "expired");
  assert.equal(calls, 8);
  for (const [point, exitCode] of [
    ["before-claim", 70],
    ["after-claim", 71],
    ["after-write", 72],
  ]) {
    await daemon.stop();
    const child = fork(
      new URL("./crash-daemon.mjs", import.meta.url),
      [stateDir, options.runnerBinaryPath, point],
      { execArgv: [], timeout: 15000 },
    );
    try {
      const exited = once(child, "exit");
      const ready = once(child, "message");
      assert.equal((await Promise.race([ready, exited]))[0], "ready");
      const runId = await submit(point);
      if (point === "after-write") await respond(runId, "allow");
      assert.equal((await exited)[0], exitCode);
      daemon = await startDaemon(options);
      const expected = point === "before-claim" ? "succeeded" : "interrupted";
      const recovered = await until(
        () => load(runId),
        (run) => run.status === expected,
      );
      assert.equal(calls, 9, "Only the unclaimed run may resume");
      if (point === "after-write") {
        assert.equal(recovered.retryBlocked, true);
        assert.equal(
          fs.readFileSync(path.join(recovered.worktreePath, "marker.txt"), "utf8"),
          "once",
        );
        const approvals = await cli("approval", "list", ...scope);
        assert.equal(approvals.filter((a) => a.runId === runId).length, 1);
      }
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill();
    }
  }
  const reviewClient = createLocalUdsClient(readDaemonDiscovery(stateDir));
  const writeId = await submit("preview-write");
  const writeApproval = await pending(writeId);
  const preview = await reviewClient.approvals.preview({
    workspaceId: ws,
    id: writeApproval.id,
    digest: writeApproval.digest,
  });
  assert.match(preview, /--- \/dev\/null/);
  assert.match(preview, /\+proposed/);
  const file = path.join((await load(writeId)).worktreePath, "SOUL.md");
  fs.writeFileSync(file, "concurrent change");
  await respond(writeId, "allow");
  assert.equal(
    (
      await until(
        () => load(writeId),
        (run) => run.status === "succeeded",
      )
    ).summary,
    "blocked",
  );
  assert.equal(fs.readFileSync(file, "utf8"), "concurrent change");
  fs.writeFileSync(path.join(repo, "SOUL.md"), "initial");
  git("add", "SOUL.md");
  git("commit", "-m", "test edit");
  const editId = await submit("preview-edit");
  const editApproval = await pending(editId);
  assert.match(
    await reviewClient.approvals.preview({
      workspaceId: ws,
      id: editApproval.id,
      digest: editApproval.digest,
    }),
    /-initial\n\+approved/,
  );
  await respond(editId, "allow");
  const changed = await until(
    () => load(editId),
    (run) => run.status === "succeeded",
  );
  assert.equal(fs.readFileSync(path.join(changed.worktreePath, "SOUL.md"), "utf8"), "approved");
  await cli("auth", "logout");
  await assert.rejects(cli("run", "list", ...scope), /auth login/);
  await assert.rejects(cli("status"), /auth login/);
});
