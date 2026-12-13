import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createAssistantMessageEventStream, type AssistantMessage } from "@earendil-works/pi-ai";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { reviewRun } from "../shared/review.js";
import { PiHarnessAdapter, startDaemon } from "../index.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");

function runnerBinaryPath(): string {
  const ext = process.platform === "win32" ? ".exe" : "";
  return path.join(REPO_ROOT, "target", "debug", `kipivod${ext}`);
}

function createDeterministicPiStreamFn(): StreamFn {
  let turn = 0;
  return (model) => {
    const stream = createAssistantMessageEventStream();
    turn += 1;
    const baseMsg: AssistantMessage = {
      role: "assistant",
      content: [],
      api: model.api,
      provider: model.provider,
      model: model.id,
      usage: {
        input: 10,
        output: 10,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 20,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: turn === 1 ? "toolUse" : "stop",
      timestamp: Date.now(),
    };

    setImmediate(() => {
      if (turn === 1) {
        const msg: AssistantMessage = {
          ...baseMsg,
          content: [
            {
              type: "toolCall",
              id: "tc_write_1",
              name: "write",
              arguments: { path: "hello.txt", content: "created-by-pi-through-runner\n" },
            },
            {
              type: "toolCall",
              id: "tc_bash_1",
              name: "bash",
              arguments: { cmd: "cat hello.txt" },
            },
          ],
          stopReason: "toolUse",
        };
        stream.push({ type: "done", reason: "toolUse", message: msg });
      } else {
        const msg: AssistantMessage = {
          ...baseMsg,
          content: [{ type: "text", text: "Completed edit and verified via approval-gated bash." }],
          stopReason: "stop",
        };
        stream.push({
          type: "text_delta",
          contentIndex: 0,
          delta: "Completed edit and verified via approval-gated bash.",
          partial: msg,
        });
        stream.push({ type: "done", reason: "stop", message: msg });
      }
    });

    return stream;
  };
}

test("Phase 1 offline local closed loop: daemon + node:sqlite + SKILL.md + PiHarnessAdapter + Rust kipivod + PTY + squash merge", async () => {
  const bin = runnerBinaryPath();
  assert.equal(
    fs.existsSync(bin),
    true,
    `Expected compiled kipivod at ${bin}. Run cargo build first.`,
  );

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "kipivo-phase1-e2e-"));
  const repoDir = path.join(tmpRoot, "repo");
  const stateDir = path.join(tmpRoot, "state");
  fs.mkdirSync(repoDir, { recursive: true });

  execFileSync("git", ["init", "-b", "main"], { cwd: repoDir });
  fs.writeFileSync(
    path.join(repoDir, ".kipivo.toml"),
    '[checks]\ncommands = ["test -f hello.txt"]\n',
  );
  fs.mkdirSync(path.join(repoDir, ".agents/skills/demo-skill"), { recursive: true });
  fs.writeFileSync(
    path.join(repoDir, ".agents/skills/demo-skill/SKILL.md"),
    "---\nname: demo-skill\ndescription: Local project demo skill\n---\nFollow local demo steps.\n",
  );
  fs.writeFileSync(path.join(repoDir, "README.md"), "# Demo\n");
  execFileSync("git", ["add", "-A"], { cwd: repoDir });
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Kipivo Test",
      "-c",
      "user.email=test@kipivo.local",
      "commit",
      "-m",
      "initial",
    ],
    { cwd: repoDir },
  );
  const baseSha = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: repoDir,
    encoding: "utf8",
  }).trim();

  const daemon = await startDaemon({
    stateDir,
    runnerBinaryPath: bin,
    projectRootForSkills: repoDir,
    harness: new PiHarnessAdapter({ streamFn: createDeterministicPiStreamFn() }),
  });

  try {
    assert.equal(
      daemon.engine.skills.listSummaries().some((s) => s.name === "demo-skill"),
      true,
    );

    const ws = daemon.engine.createWorkspace("Offline Local Workspace");
    const project = daemon.engine.registerProject({
      workspaceId: ws.id,
      name: "demo-repo",
      kind: "git",
      rootPath: repoDir,
      defaultBranch: "main",
    });

    const now = Date.now();
    const taskRes = daemon.engine.executeCommand({
      v: 1,
      commandId: "cmd_e2e_task",
      clientKind: "local",
      deviceId: "host-local-cli",
      workspaceId: ws.id,
      issuedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 60_000).toISOString(),
      nonce: "nonce-e2e-task-01",
      body: {
        type: "task.create",
        projectId: project.id,
        prompt: "Create hello.txt and inspect it",
      },
    });
    assert.equal(taskRes.ok, true);
    const taskId = String(taskRes.data.taskId);

    const runRes = daemon.engine.executeCommand({
      v: 1,
      commandId: "cmd_e2e_run",
      clientKind: "local",
      deviceId: "host-local-cli",
      workspaceId: ws.id,
      issuedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 60_000).toISOString(),
      nonce: "nonce-e2e-run-01",
      body: { type: "run.start", taskId },
    });
    assert.equal(runRes.ok, true);
    const runId = String(runRes.data.runId);
    // Approve the bash tool call automatically when PolicyEngine pauses PiHarnessAdapter
    const unsubscribeApproval = daemon.engine.onWorkspaceEvent((ev) => {
      if (ev.kind === "approval.requested") {
        const payload = ev.payload as { approval: { id: string; digest: string } };
        const aprRes = daemon.engine.executeCommand({
          v: 1,
          commandId: `cmd_apr_${payload.approval.id}`,
          clientKind: "local",
          deviceId: "host-local-cli",
          workspaceId: ws.id,
          issuedAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          nonce: `nonce-apr-${payload.approval.id}`,
          body: {
            type: "approval.respond",
            approvalId: payload.approval.id,
            decision: "allow",
            digest: payload.approval.digest,
          },
        });
        assert.equal(aprRes.ok, true);
      }
    });

    await daemon.engine.flushOutbox();
    await waitFor(() => daemon.storage.runs.get(runId)?.status === "succeeded", 5000);
    const harnessResult = daemon.storage.runs.get(runId)!;
    assert.equal(harnessResult.baseSha, baseSha);
    assert.equal(harnessResult.harnessState, "finished");
    assert.equal(harnessResult.retryBlocked, true);
    await assert.rejects(daemon.engine.executeHarnessRun(runId));
    const review = await reviewRun(harnessResult, repoDir);
    assert.match(review.diff, /hello\.txt/);
    const checked = daemon.engine.executeCommand({
      v: 1,
      commandId: "cmd_e2e_check",
      clientKind: "local",
      deviceId: "host-local-cli",
      workspaceId: ws.id,
      issuedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60000).toISOString(),
      nonce: "nonce_e2e_check_001",
      body: { type: "check.run", runId, digest: review.digest },
    });
    assert.ok(checked.ok);
    await daemon.engine.flushOutbox();
    await waitFor(() => daemon.storage.runs.get(runId)?.lastCheck?.status === "passed", 5000);
    daemon.engine.handleRunnerMessage({
      type: "execution.event",
      executionId: daemon.storage.runs.get(runId)!.executionId,
      spoolSeq: 100,
      at: new Date().toISOString(),
      kind: "check.failed",
      payloadJson: JSON.stringify({ checkId: "older", ok: false }),
    });
    assert.equal(daemon.storage.runs.get(runId)?.lastCheck?.status, "passed");
    unsubscribeApproval();
    assert.match(harnessResult.summary ?? "", /Completed edit/);

    // Verify PTY open + headless VT snapshot through real kipivod
    const ptyOpen = daemon.engine.executeCommand({
      v: 1,
      commandId: "cmd_e2e_pty_open",
      clientKind: "local",
      deviceId: "host-local-cli",
      workspaceId: ws.id,
      issuedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      nonce: "nonce-e2e-pty-01",
      body: {
        type: "pty.open",
        runId,
        projectId: project.id,
        owner: "human",
        cols: 80,
        rows: 24,
        command: ["/bin/sh", "-c", "printf 'PHASE1_PTY_OK\\n'; sleep 2"],
      },
    });
    assert.equal(ptyOpen.ok, true);
    const ptyId = String(ptyOpen.data.ptyId);
    await daemon.engine.flushOutbox();

    let snapshotOk = false;
    for (let i = 0; i < 20; i += 1) {
      await new Promise((r) => setTimeout(r, 100));
      daemon.engine.executeCommand({
        v: 1,
        commandId: `cmd_e2e_pty_snap_${i}`,
        clientKind: "local",
        deviceId: "host-local-cli",
        workspaceId: ws.id,
        issuedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        nonce: `nonce-e2e-snap-${i}`,
        body: { type: "pty.snapshot", ptyId },
      });
      await daemon.engine.flushOutbox();
      const snap = daemon.engine.getLatestPtySnapshot(ptyId);
      if (snap?.screenText.includes("PHASE1_PTY_OK")) {
        snapshotOk = true;
        break;
      }
    }
    assert.equal(snapshotOk, true, "Expected PTY snapshot to include PHASE1_PTY_OK");

    // Merge worktree back into main branch using expectedHeadSha CAS check
    const mergeRes = daemon.engine.executeCommand({
      v: 1,
      commandId: "cmd_e2e_merge",
      clientKind: "local",
      deviceId: "host-local-cli",
      workspaceId: ws.id,
      issuedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      nonce: "nonce-e2e-merge-01",
      body: {
        type: "merge.execute",
        runId,
        strategy: "squash",
        expectedHeadSha: review.expectedHeadSha,
        digest: review.digest,
      },
    });
    assert.equal(mergeRes.ok, true);
    await daemon.engine.flushOutbox();

    await waitFor(() => daemon.storage.runs.get(runId)?.status === "merged", 5000);
    assert.equal(
      fs.readFileSync(path.join(repoDir, "hello.txt"), "utf8"),
      "created-by-pi-through-runner\n",
    );

    // Offline FTS5 search finds our task cleanly
    const hits = daemon.storage.search.query({ workspaceId: ws.id, query: "hello.txt" });
    assert.equal(hits.length > 0, true);
  } finally {
    await daemon.stop("test complete");
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

async function waitFor(predicate: () => boolean, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error("Timed out waiting for condition");
}
