import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import { join } from "node:path";
import test from "node:test";
import { createLocalUdsClient, streamLocalUdsEvents } from "./uds-client.js";

test(
  "local RPC and event subscriptions never share sockets across discovery reads",
  { timeout: 10000 },
  async (t) => {
    const dir = process.platform === "win32" ? undefined : mkdtempSync("/tmp/kipivo-uds-");
    const socketPath = dir ? join(dir, "core.sock") : `\\\\.\\pipe\\kipivo-test-${randomUUID()}`;
    const sockets = new Set();
    const server = http.createServer((req, res) => {
      sockets.add(req.socket);
      req.resume();
      if (req.url?.startsWith("/events/stream?")) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.end('data: {"workspaceSeq":1}\n\n');
      } else {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ json: { status: "ok" } }));
      }
    });
    t.after(async () => {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
      if (dir) rmSync(dir, { recursive: true, force: true });
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(socketPath, resolve);
    });
    // Reusing a connection is observable without racing the OS closing the old
    // daemon's socket. A process restart can rebind this exact path immediately.
    const events: unknown[] = [];
    for (const token of ["first", "second"]) {
      const options = { socketPath, token };
      assert.equal((await createLocalUdsClient(options).health()).status, "ok");
      await streamLocalUdsEvents({
        ...options,
        workspaceId: "workspace",
        onEvent: (event) => {
          events.push(event.workspaceSeq);
        },
      });
    }
    assert.deepEqual(events, [1, 1]);
    assert.equal(sockets.size, 4);
  },
);
