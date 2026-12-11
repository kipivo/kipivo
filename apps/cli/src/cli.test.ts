import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runCli } from "./cli-runner.js";
import { createLocalUdsClient, readDaemonDiscovery } from "./uds-client.js";

const CLI_ENTRY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "index.js");

test("kipivo serve boots lazy daemon over UDS and serves authenticated oRPC requests from LocalUdsClient", async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "kipivo-cli-uds-"));
  const child = spawn(process.execPath, [CLI_ENTRY, "serve", "--state-dir", stateDir], {
    stdio: ["ignore", "pipe", "pipe"],
  });

  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error("Timed out waiting for kipivo serve")),
        5000,
      );
      let stdout = "";
      child.stdout.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf8");
        if (stdout.includes('"listening"')) {
          clearTimeout(timeout);
          resolve();
        }
      });
      child.once("exit", (code) => {
        clearTimeout(timeout);
        reject(new Error(`kipivo serve exited early with code ${String(code)}`));
      });
    });

    const discovery = readDaemonDiscovery(stateDir);
    assert.equal(fs.existsSync(discovery.socketPath), true);

    const client = createLocalUdsClient({
      socketPath: discovery.socketPath,
      token: discovery.token,
    });

    const health = await client.health();
    assert.equal(health.status, "ok");

    const hello = await client.hello({
      protocolVersion: 1,
      minSupportedVersion: 1,
      clientKind: "local",
      clientName: "kipivo-cli",
      clientVersion: "0.0.1-canary.0",
    });
    assert.equal(hello.protocolVersion, 1);
    assert.equal(hello.capabilities.includes("pty:write"), true);

    const ws = await client.workspaces.create({ name: "CLI Workspace" });
    assert.equal(ws.name, "CLI Workspace");

    const list = await client.workspaces.list();
    assert.equal(list.length, 1);

    // Phase 3: Online backup + verify + workspace export + diagnostic bundle over UDS oRPC
    const backup = await client.backup.create();
    assert.equal(fs.existsSync(backup.backupPath), true);
    assert.equal(fs.existsSync(backup.manifestPath), true);

    const verification = await client.backup.verify({ backupDbPath: backup.backupPath });
    assert.equal(verification.ok, true);
    assert.equal(verification.integrityCheck, "ok");

    const exported = await client.backup.exportWorkspace({ workspaceId: ws.id });
    assert.equal(fs.existsSync(exported.exportPath), true);

    const imported = await client.backup.importWorkspace({
      inputPath: exported.exportPath,
      targetWorkspaceId: "ws_restored_copy",
    });
    assert.equal(imported.workspaceId, "ws_restored_copy");

    const listAfterImport = await client.workspaces.list();
    assert.equal(listAfterImport.length, 2);

    const diag = await client.diagnostics.export();
    assert.equal(fs.existsSync(diag.bundlePath), true);
    assert.equal(diag.workspaceCount, 2);

    // Full CLI subcommand runner exercise (task, run, review, pty, goals, memory, routines, NDJSON events)
    const execCli = async (args: string[]): Promise<string> => {
      const lines: string[] = [];
      await runCli([...args, "--state-dir", stateDir], {
        stdout: (line) => lines.push(line),
        stderr: () => {},
      });
      return lines.join("\n");
    };

    const proj = JSON.parse(
      await execCli([
        "projects",
        "register",
        "--workspace",
        ws.id,
        "--name",
        "demo",
        "--kind",
        "directory",
        "--root",
        stateDir,
      ]),
    ) as { id: string };
    assert.ok(proj.id.startsWith("proj_"));

    const taskOut = JSON.parse(
      await execCli([
        "task",
        "create",
        "--workspace",
        ws.id,
        "--project",
        proj.id,
        "--prompt",
        "Build CLI review workflow",
      ]),
    ) as { ok: boolean; data: { taskId: string } };
    assert.equal(taskOut.ok, true);

    const runOut = JSON.parse(
      await execCli(["run", "start", "--workspace", ws.id, "--task", taskOut.data.taskId]),
    ) as { ok: boolean; data: { runId: string } };
    assert.equal(runOut.ok, true);

    const revAdd = JSON.parse(
      await execCli([
        "review",
        "comment",
        "--workspace",
        ws.id,
        "--run",
        runOut.data.runId,
        "--file",
        "src/index.ts",
        "--line-start",
        "10",
        "--line-end",
        "14",
        "--body",
        "Handle empty input gracefully",
        "--steer",
      ]),
    ) as { ok: boolean; data: { commentId: string; steered: boolean } };
    assert.equal(revAdd.ok, true);
    assert.equal(revAdd.data.steered, true);

    const revList = JSON.parse(
      await execCli(["review", "list", "--run", runOut.data.runId]),
    ) as Array<{ id: string; status: string }>;
    assert.equal(revList.length, 1);
    assert.equal(revList[0]?.status, "open");

    const revResolve = JSON.parse(
      await execCli([
        "review",
        "resolve",
        "--workspace",
        ws.id,
        "--comment",
        revAdd.data.commentId,
      ]),
    ) as { ok: boolean; data: { status: string } };
    assert.equal(revResolve.ok, true);
    assert.equal(revResolve.data.status, "resolved");

    const ptyOpen = JSON.parse(
      await execCli(["pty", "open", "--workspace", ws.id, "--project", proj.id]),
    ) as { ok: boolean; data: { ptyId: string } };
    assert.equal(ptyOpen.ok, true);
    const ptySnap = JSON.parse(await execCli(["pty", "snapshot", "--pty", ptyOpen.data.ptyId])) as {
      ptyId: string;
    };
    assert.equal(ptySnap.ptyId, ptyOpen.data.ptyId);
    const ptyClose = JSON.parse(
      await execCli(["pty", "close", "--workspace", ws.id, "--pty", ptyOpen.data.ptyId]),
    ) as { ok: boolean };
    assert.equal(ptyClose.ok, true);

    const goal = JSON.parse(
      await execCli(["goals", "create", "--workspace", ws.id, "--title", "Ship GA"]),
    ) as { goalId: string };
    assert.ok(goal.goalId);
    const mem = JSON.parse(
      await execCli([
        "memory",
        "record",
        "--workspace",
        ws.id,
        "--key",
        "cli.format",
        "--value",
        "ndjson",
      ]),
    ) as { key: string };
    assert.equal(mem.key, "cli.format");
    const routine = JSON.parse(
      await execCli([
        "routines",
        "create",
        "--workspace",
        ws.id,
        "--name",
        "nightly-check",
        "--prompt",
        "Check CI",
        "--interval",
        "3600",
      ]),
    ) as { routineId: string };
    assert.ok(routine.routineId);

    const ndjsonEvents = await execCli(["events", "--workspace", ws.id, "--json"]);
    const eventLines = ndjsonEvents
      .split("\n")
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as { kind: string });
    assert.equal(
      eventLines.some((e) => e.kind === "review.comment.added"),
      true,
    );
    assert.equal(
      eventLines.some((e) => e.kind === "run.steered"),
      true,
    );

    const shutdown = await client.daemon.shutdown({ reason: "cli test complete" });
    assert.equal(shutdown.ok, true);

    await new Promise<void>((resolve) => {
      child.once("exit", () => resolve());
    });
  } finally {
    if (child.exitCode === null) {
      child.kill("SIGTERM");
    }
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});
