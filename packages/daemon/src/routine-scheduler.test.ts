import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { startDaemon } from "./server.js";

async function callUdsRpc<T>(
  socketPath: string,
  token: string,
  procedurePath: string,
  input?: unknown,
): Promise<T> {
  const payload = JSON.stringify(input === undefined ? {} : { json: input });
  const raw = await new Promise<string>((resolve, reject) => {
    const req = http.request(
      {
        socketPath,
        path: `/rpc/${procedurePath}`,
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          "content-length": String(Buffer.byteLength(payload)),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          if ((res.statusCode ?? 500) >= 400) {
            reject(new Error(`oRPC ${procedurePath} failed (${res.statusCode}): ${text}`));
            return;
          }
          resolve(text);
        });
      },
    );
    req.on("error", reject);
    req.write(payload);
    req.end();
  });
  const parsed = JSON.parse(raw) as { json: T };
  return parsed.json;
}

test("Wave 4 RoutineScheduler ticks due routines and Daemon exposes mcp.* and evolution.bestOfN oRPC", async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "kipivo-wave4-daemon-"));
  const daemon = await startDaemon({
    stateDir,
    routineTickIntervalMs: 60_000,
    mcpFetchImpl: async () =>
      new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: {
            tools: [{ name: "search_issues", description: "Search issues", readOnly: true }],
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
  });

  try {
    const rpc = <T>(proc: string, input?: unknown) =>
      callUdsRpc<T>(daemon.info.socketPath, daemon.info.token, proc, input);

    const ws = await rpc<{ id: string }>("workspaces/create", { name: "Wave4 Workspace" });
    const goal = await rpc<{ goalId: string }>("goals/create", {
      workspaceId: ws.id,
      title: "Keep CI green",
    });
    await rpc("routines/create", {
      workspaceId: ws.id,
      goalId: goal.goalId,
      name: "ci-heartbeat",
      intervalSeconds: 1,
      prompt: "Urgent routine check for failed CI",
    });

    // Advance time 2 seconds and tick RoutineScheduler
    const triggered = await daemon.scheduler.tickOnce(Date.now() + 2_000);
    assert.equal(triggered.length, 1);
    assert.equal(triggered[0]?.shouldWakeCodingAgent, true);
    assert.equal(daemon.scheduler.stats().tickCount >= 1, true);

    // Register + discover MCP server via oRPC
    const reg = await rpc<{ serverId: string; discoveredToolCount: number }>("mcp/register", {
      serverId: "linear",
      transport: "http_sse",
      endpoint: "http://127.0.0.1:8888/linear",
      readOnlyByDefault: true,
      discover: true,
    });
    assert.equal(reg.discoveredToolCount, 1);

    const mcpSnap = await rpc<{
      servers: Array<{ serverId: string }>;
      tools: Array<{ toolName: string }>;
    }>("mcp/list");
    assert.equal(mcpSnap.servers.length, 1);
    assert.equal(mcpSnap.tools[0]?.toolName, "search_issues");

    const removed = await rpc<{ removed: boolean }>("mcp/remove", { serverId: "linear" });
    assert.equal(removed.removed, true);

    // Best-of-N candidate planning & evaluation via oRPC
    const evalOut = await rpc<{
      plans: Array<{ candidateId: string }>;
      winnerCandidateId: string | null;
      winnerCheckScore: number | null;
      disqualifiedCount: number;
      promotionSummary: string;
    }>("evolution/bestOfN", {
      parentRunId: "run_evo_1",
      baseSha: "abc1234567890",
      count: 2,
      candidates: [
        {
          candidateId: "run_evo_1_cand_1",
          baseSha: "abc1234567890",
          headSha: "def1111",
          touchedFiles: ["packages/features/src/diff.ts"],
          checksPassed: true,
          checkScore: 98,
          diffLinesChanged: 42,
          durationMs: 4000,
          summary: "Clean patch",
        },
        {
          candidateId: "run_evo_1_cand_2",
          baseSha: "abc1234567890",
          headSha: "def2222",
          touchedFiles: ["AGENTS.md"],
          checksPassed: true,
          checkScore: 100,
          diffLinesChanged: 4,
          durationMs: 1000,
          summary: "Illegal L3 modification",
        },
      ],
    });
    assert.equal(evalOut.plans.length, 2);
    assert.equal(evalOut.winnerCandidateId, "run_evo_1_cand_1");
    assert.equal(evalOut.winnerCheckScore, 98);
    assert.equal(evalOut.disqualifiedCount, 1);
  } finally {
    await daemon.stop("wave4 test complete");
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});
