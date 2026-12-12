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
    assert.equal(fullSse.includes("event: workspace_event"), true);
    assert.equal(fullSse.includes("event: sync_ready"), true);
    assert.equal(fullSse.includes("workspace.created"), true);
    assert.equal(fullSse.includes("project.registered"), true);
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
    const runB = createRun(wsB.id, projB.id, "b");

    const receivedA: string[] = [];
    const receivedB: string[] = [];

    const openStream = (workspaceId: string, bucket: string[]) =>
      new Promise<{ close: () => void }>((resolve, reject) => {
        const req = http.request(
          {
            socketPath: daemon.info.socketPath,
            path: `/events/stream?workspaceId=${encodeURIComponent(workspaceId)}&afterSeq=0`,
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

    const subA = await openStream(wsA.id, receivedA);
    const subB = await openStream(wsB.id, receivedB);

    await Promise.all([
      daemon.engine.executeHarnessRun(runA),
      daemon.engine.executeHarnessRun(runB),
    ]);

    // Give sockets a tick to flush
    await new Promise((r) => setTimeout(r, 100));
    subA.close();
    subB.close();

    const textA = receivedA.join("");
    const textB = receivedB.join("");

    assert.equal(textA.includes(`SECRET_FOR_${wsA.id}_${runA}`), true);
    assert.equal(textA.includes(`SECRET_FOR_${wsB.id}_${runB}`), false);
    assert.equal(textB.includes(`SECRET_FOR_${wsB.id}_${runB}`), true);
    assert.equal(textB.includes(`SECRET_FOR_${wsA.id}_${runA}`), false);
  } finally {
    await daemon.stop("sse isolation test complete");
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});
