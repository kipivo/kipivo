import assert from "node:assert/strict";
import test from "node:test";
import { createTauriBridgeFetch, KipivoClient, WorkspaceCursorSync } from "./index.js";

test("WorkspaceCursorSync advances monotonically and deduplicates overlapping replays", () => {
  const sync = new WorkspaceCursorSync();
  assert.equal(sync.getCursor("ws_1"), 0);

  const batch1 = sync.advance("ws_1", [
    {
      eventId: "ev_1",
      workspaceId: "ws_1",
      workspaceSeq: 1,
      at: "2026-12-11T08:00:00.000Z",
      entityType: "task",
      entityId: "t_1",
      kind: "task.created",
      version: 1,
      payload: {},
    },
    {
      eventId: "ev_2",
      workspaceId: "ws_1",
      workspaceSeq: 2,
      at: "2026-12-11T08:00:01.000Z",
      entityType: "run",
      entityId: "r_1",
      kind: "run.running",
      version: 2,
      payload: {},
    },
  ]);
  assert.equal(batch1.length, 2);
  assert.equal(sync.getCursor("ws_1"), 2);

  // Overlapping replay must skip seq <= 2
  const batch2 = sync.advance("ws_1", [batch1[1]!]);
  assert.equal(batch2.length, 0);
  assert.equal(sync.getCursor("ws_1"), 2);

  // Gap detection: seq=3 is contiguous (no gap), seq=5 signals a gap
  assert.equal(sync.hasGap("ws_1", 3), false);
  assert.equal(sync.hasGap("ws_1", 5), true);
});

test("createTauriBridgeFetch proxies HTTP requests through Tauri invoke without opening TCP", async () => {
  const calls: Array<{ method: string; path: string }> = [];
  const bridgeFetch = createTauriBridgeFetch(async (_cmd, args) => {
    calls.push({ method: args.method, path: args.path });
    return {
      status: 200,
      headers: { "content-type": "application/json" },
      bodyBase64: btoa('{"ok":true}'),
    };
  });

  const res = await bridgeFetch("http://kipivo.local/rpc/health", { method: "POST", body: "{}" });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
  assert.deepEqual(calls, [{ method: "POST", path: "/rpc/health" }]);

  const client = new KipivoClient({
    fetchImpl: bridgeFetch,
    clientKind: "local",
    clientName: "kipivo-desktop",
    clientVersion: "0.0.1-canary.0",
    deviceId: "host-local-desktop",
  });
  const env = client.buildCommandEnvelope({
    workspaceId: "ws_1",
    body: { type: "task.create", projectId: "proj_1", prompt: "Build cockpit" },
  });
  assert.equal(env.v, 1);
  assert.equal(env.clientKind, "local");
});
