import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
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
    assert.equal(fullSse.includes("workspace.created"), true);
    assert.equal(fullSse.includes("project.registered"), true);
  } finally {
    await daemon.stop("sse test complete");
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});
