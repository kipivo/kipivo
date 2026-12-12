import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { HarnessAdapterPort } from "@kipivo/core";
import { startDaemon } from "./server.js";

test("Daemon UDS /events/stream replays backlog and pushes live WorkspaceEvents over SSE", async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "kipivo-sse-"));
  const daemon = await startDaemon({ stateDir, hostId: "host_sse" });

  try {
    const ws = daemon.engine.createWorkspace("Live SSE WS");

    daemon.storage.runInTransaction(() => {
      for (let i = 0; i < 230; i++) {
        daemon.storage.appendWorkspaceEvent({
          eventId: "ev_backlog_" + i,
          workspaceId: ws.id,
          at: new Date().toISOString(),
          entityType: "workspace",
          entityId: ws.id,
          kind: "test.backlog",
          version: 1,
          payload: {},
        });
      }
    });
    const receivedChunks: string[] = [];
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Timed out waiting for SSE events")), 5000);
      const req = http.request(
        {
          socketPath: daemon.info.socketPath,
          path: `/events/stream?workspaceId=${encodeURIComponent(ws.id)}&afterSeq=0`,
          method: "GET",
          headers: {
            authorization: `Bearer ${daemon.info.token}`,
          },
        },
        (res) => {
          assert.equal(res.statusCode, 200);
          let triggeredLive = false;
          res.on("data", (buf: Buffer) => {
            const text = buf.toString("utf8");
            receivedChunks.push(text);
            const joined = receivedChunks.join("");
            if (!triggeredLive && joined.includes("workspace.created")) {
              triggeredLive = true;
              daemon.engine.registerProject({
                workspaceId: ws.id,
                name: "live-proj",
                kind: "directory",
                rootPath: stateDir,
              });
            }
            if (joined.includes("project.registered")) {
              clearTimeout(timeout);
              req.destroy();
              resolve();
            }
          });
        },
      );
      req.on("error", (err) => {
        if ((err as NodeJS.ErrnoException).code !== "ECONNRESET") {
          clearTimeout(timeout);
          reject(err);
        }
      });
      req.end();
    });

    const fullSse = receivedChunks.join("");
    assert.deepEqual(
      [...fullSse.matchAll(/^id: (\d+)/gm)].map((m) => Number(m[1])),
      Array.from({ length: 232 }, (_, i) => i + 1),
    );
    assert.equal(fullSse.includes("event: workspace_event"), true);
    assert.equal(fullSse.includes("event: sync_ready"), true);
    assert.equal(fullSse.includes("workspace.created"), true);
    assert.equal(fullSse.includes("project.registered"), true);
    // Resume inside the first page, with over 200 events still pending.
    const resumed = await new Promise<string>((resolve, reject) => {
      const req = http.get(
        {
          socketPath: daemon.info.socketPath,
          path: "/events/stream?workspaceId=" + ws.id + "&afterSeq=21",
          headers: { authorization: "Bearer " + daemon.info.token },
        },
        (res) => {
          let data = "";
          res.setEncoding("utf8");
          res.on("data", (chunk) => {
            data += chunk;
            if (data.includes("event: sync_ready")) {
              req.destroy();
              resolve(data);
            }
          });
        },
      );
      req.on("error", reject);
      req.setTimeout(5000, () => req.destroy(new Error("Reconnect timed out")));
    });
    assert.deepEqual(
      [...resumed.matchAll(/^id: (\d+)/gm)].map((m) => Number(m[1])),
      Array.from({ length: 211 }, (_, i) => i + 22),
    );
  } finally {
    await daemon.stop("sse test complete");
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("Daemon UDS /events/stream strictly isolates stream_chunk events across concurrent workspaces and runs", async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "kipivo-sse-iso-"));
  const harness: HarnessAdapterPort = {
    name: "isolation-mock",
    async runSession(ctx) {
      ctx.emitStreamChunk("tool.call", { callId: "tool_" + ctx.run.id });
      ctx.emitStreamChunk("token.delta", {
        delta: `SECRET_FOR_${ctx.run.workspaceId}_${ctx.run.id}`,
      });
      return {
        summary: `done ${ctx.run.id}`,
        resolvedProfileName: "mock-primary",
        resolvedProvider: "openai",
        resolvedModelId: "gpt-5-codex",
      };
    },
  };
  const daemon = await startDaemon({ stateDir, hostId: "host_iso", harness });

  try {
    const wsA = daemon.engine.createWorkspace("Workspace A");
    const wsB = daemon.engine.createWorkspace("Workspace B");
    const projA = daemon.engine.registerProject({
      workspaceId: wsA.id,
      name: "proj-a",
      kind: "directory",
      rootPath: stateDir,
    });
    const projB = daemon.engine.registerProject({
      workspaceId: wsB.id,
      name: "proj-b",
      kind: "directory",
      rootPath: stateDir,
    });

    const nowIso = new Date().toISOString();
    const expIso = new Date(Date.now() + 60_000).toISOString();
    const createRun = (workspaceId: string, projectId: string, tag: string) => {
      const taskRes = daemon.engine.executeCommand({
        v: 1,
        commandId: `cmd_t_${tag}`,
        clientKind: "local",
        deviceId: "dev_1",
        workspaceId,
        issuedAt: nowIso,
        expiresAt: expIso,
        nonce: `nonce_t_${tag}_0001`,
        body: { type: "task.create", projectId, prompt: `prompt ${tag}` },
      });
      assert.equal(taskRes.ok, true);
      const runRes = daemon.engine.executeCommand({
        v: 1,
        commandId: `cmd_r_${tag}`,
        clientKind: "local",
        deviceId: "dev_1",
        workspaceId,
        issuedAt: nowIso,
        expiresAt: expIso,
        nonce: `nonce_r_${tag}_0001`,
        body: { type: "run.start", taskId: String(taskRes.ok ? taskRes.data.taskId : "") },
      });
      assert.equal(runRes.ok, true);
      return String(runRes.ok ? runRes.data.runId : "");
    };

    const runA = createRun(wsA.id, projA.id, "a");
    const runA2 = createRun(wsA.id, projA.id, "a2");
    const runB = createRun(wsB.id, projB.id, "b");

    const receivedA: string[] = [];
    const receivedB: string[] = [];

    const openStream = (workspaceId: string, bucket: string[], runId = "") =>
      new Promise<{ close: () => void }>((resolve, reject) => {
        const req = http.request(
          {
            socketPath: daemon.info.socketPath,
            path: `/events/stream?workspaceId=${encodeURIComponent(workspaceId)}&afterSeq=0&runId=${runId}`,
            method: "GET",
            headers: { authorization: `Bearer ${daemon.info.token}` },
          },
          (res) => {
            res.on("data", (buf: Buffer) => {
              const text = buf.toString("utf8");
              bucket.push(text);
              if (bucket.join("").includes("event: sync_ready")) {
                resolve({ close: () => req.destroy() });
              }
            });
          },
        );
        req.on("error", (err) => {
          if ((err as NodeJS.ErrnoException).code !== "ECONNRESET") reject(err);
        });
        req.end();
      });

    const filtered: string[] = [];
    const onlyA = await openStream(wsA.id, filtered, runA);
    const subA = await openStream(wsA.id, receivedA);
    const subB = await openStream(wsB.id, receivedB);

    for (const id of [runA, runA2, runB]) {
      const run = daemon.storage.getRun(id)!;
      const ptyId = "pty_" + id;
      daemon.storage.insertPtySession({
        id: ptyId,
        workspaceId: run.workspaceId,
        runId: id,
        owner: "human",
        cols: 80,
        rows: 24,
        cwd: stateDir,
        active: true,
        createdAt: nowIso,
      });
      daemon.engine.handleRunnerMessage({
        type: "pty.data",
        ptyId,
        seq: 1,
        dataBase64: Buffer.from(id).toString("base64"),
      });
      daemon.engine.handleRunnerMessage({
        type: "execution.event",
        executionId: run.executionId,
        kind: "check.log",
        spoolSeq: 1,
        at: nowIso,
        payloadJson: JSON.stringify("log_" + id),
      });
      daemon.engine.handleRunnerMessage({
        type: "execution.accepted",
        executionId: run.executionId,
        worktreePath: stateDir,
        acceptedAt: nowIso,
      });
    }

    daemon.engine.handleRunnerMessage({
      type: "pty.data",
      ptyId: "unknown",
      seq: 1,
      dataBase64: "dGVzdA==",
    });
    daemon.engine.handleRunnerMessage({
      type: "execution.event",
      executionId: "unknown",
      kind: "check.log",
      spoolSeq: 1,
      at: nowIso,
      payloadJson: "unknown-check",
    });
    assert.equal(daemon.engine.droppedStreamCount, 2);
    // Give sockets a tick to flush
    await new Promise((r) => setTimeout(r, 100));
    onlyA.close();
    assert.ok(filtered.join("").includes("SECRET_FOR_" + wsA.id + "_" + runA));
    assert.ok(!filtered.join("").includes("SECRET_FOR_" + wsA.id + "_" + runA2));
    assert.ok(receivedA.join("").includes("SECRET_FOR_" + wsA.id + "_" + runA2));
    subA.close();
    subB.close();

    const textA = receivedA.join("");
    const textB = receivedB.join("");

    for (const frame of ["pty_", "log_", "tool_"]) {
      assert.ok(textA.includes(frame + runA) && textA.includes(frame + runA2));
      assert.ok(!textA.includes(frame + runB));
      assert.ok(
        textB.includes(frame + runB) &&
          !textB.includes(frame + runA) &&
          !textB.includes(frame + runA2),
      );
      assert.ok(
        filtered.join("").includes(frame + runA) && !filtered.join("").includes(frame + runA2),
      );
    }
    assert.ok(!textB.includes("tool_" + runA2));
    assert.ok(!textA.includes("unknown-check") && !textB.includes("unknown-check"));
    assert.equal(textA.includes(`SECRET_FOR_${wsA.id}_${runA}`), true);
    assert.equal(textA.includes(`SECRET_FOR_${wsB.id}_${runB}`), false);
    assert.equal(textB.includes(`SECRET_FOR_${wsB.id}_${runB}`), true);
    assert.equal(textB.includes(`SECRET_FOR_${wsA.id}_${runA}`), false);
  } finally {
    await daemon.stop("sse isolation test complete");
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});
