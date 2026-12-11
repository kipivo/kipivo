import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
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
