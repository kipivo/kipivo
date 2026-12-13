import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { RoutineScheduler, type RoutineSchedulerStep } from "./routine-scheduler.js";
import type { RoutineTriggerResult } from "../assistant/proactive.js";
import { startDaemon } from "./server.js";

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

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
        agent: false,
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

test("RoutineScheduler.stop() suppresses post-stop callbacks and awaits in-flight routine evaluation", async () => {
  const evalGate = createDeferred<RoutineTriggerResult[]>();
  let onTriggeredCalls = 0;
  let assistantTicks = 0;

  const scheduler = new RoutineScheduler({
    proactive: {
      evaluateDueRoutines: () => evalGate.promise,
    },
    onTriggered: () => {
      onTriggeredCalls += 1;
    },
    assistant: {
      tick: () => {
        assistantTicks += 1;
      },
    },
  });

  const tickPromise = scheduler.tickOnce(1_000);
  assert.equal(scheduler.stats().inFlight, true);

  let stopResolved = false;
  const stopPromise = scheduler.stop().then(() => {
    stopResolved = true;
  });

  // Yield a microtask: stop() must remain pending until the in-flight tick finishes.
  await Promise.resolve();
  assert.equal(stopResolved, false);
  assert.equal(scheduler.stats().stopped, true);

  evalGate.resolve([
    {
      routineId: "rtn_1",
      workspaceId: "ws_1",
      shouldWakeCodingAgent: true,
      nextRunAt: new Date(2_000).toISOString(),
    },
  ]);

  const results = await tickPromise;
  await stopPromise;

  assert.equal(stopResolved, true);
  assert.deepEqual(results, []);
  assert.equal(onTriggeredCalls, 0);
  assert.equal(assistantTicks, 0);
  assert.equal(scheduler.stats().inFlight, false);
  assert.equal(scheduler.stats().tickCount, 0);

  // Subsequent manual ticks stay blocked while stopped.
  assert.deepEqual(await scheduler.tickOnce(3_000), []);
});

test("RoutineScheduler.stop() suppresses assistant.tick() if stopped during onTriggered and drains background lanes", async () => {
  const triggeredGate = createDeferred<void>();
  const automationsGate = createDeferred<void>();
  const knowledgeGate = createDeferred<void>();
  let assistantTicks = 0;
  let automationCalls = 0;
  let knowledgeCalls = 0;

  const scheduler = new RoutineScheduler({
    proactive: {
      evaluateDueRoutines: async () => [
        {
          routineId: "rtn_2",
          workspaceId: "ws_1",
          shouldWakeCodingAgent: false,
          nextRunAt: new Date(5_000).toISOString(),
        },
      ],
    },
    botAutomations: {
      tick: async () => {
        automationCalls += 1;
        await automationsGate.promise;
      },
    },
    botKnowledge: {
      tick: async () => {
        knowledgeCalls += 1;
        await knowledgeGate.promise;
      },
    },
    onTriggered: async () => {
      await triggeredGate.promise;
    },
    assistant: {
      tick: () => {
        assistantTicks += 1;
      },
    },
  });

  const tickPromise = scheduler.tickOnce(1_000);
  // Wait until evaluateDueRoutines settles and onTriggered is awaiting triggeredGate.
  await new Promise((r) => setTimeout(r, 10));

  let stopResolved = false;
  const stopA = scheduler.stop().then(() => {
    stopResolved = true;
  });
  const stopB = scheduler.stop();

  triggeredGate.resolve();
  await tickPromise;
  await new Promise((r) => setTimeout(r, 10));

  // Still draining background lanes.
  assert.equal(stopResolved, false);
  assert.equal(assistantTicks, 0);

  automationsGate.resolve();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(stopResolved, false);

  knowledgeGate.resolve();
  await Promise.all([stopA, stopB]);

  assert.equal(stopResolved, true);
  assert.equal(automationCalls, 1);
  assert.equal(knowledgeCalls, 1);
  assert.equal(assistantTicks, 0);
  assert.equal(scheduler.stats().inFlight, false);
});

test("RoutineScheduler enforces single-flight on slow background lanes and isolates step errors", async () => {
  const automationsGate = createDeferred<void>();
  const knowledgeGate = createDeferred<void>();
  let automationCalls = 0;
  let knowledgeCalls = 0;
  let assistantTicks = 0;
  const errors: Array<{ step: RoutineSchedulerStep; message: string }> = [];

  const scheduler = new RoutineScheduler({
    proactive: {
      evaluateDueRoutines: async () => [],
    },
    botPlans: {
      tick: () => {
        throw new Error("plans boom");
      },
    },
    botJobs: {
      tick: () => {
        throw new Error("jobs boom");
      },
    },
    botAutomations: {
      tick: async () => {
        automationCalls += 1;
        await automationsGate.promise;
        throw new Error("automations boom");
      },
    },
    botKnowledge: {
      tick: async () => {
        knowledgeCalls += 1;
        await knowledgeGate.promise;
      },
    },
    assistant: {
      tick: () => {
        assistantTicks += 1;
      },
    },
    onError: (step, err) => {
      errors.push({ step, message: err instanceof Error ? err.message : String(err) });
    },
  });

  // First tick: botPlans and botJobs throw, yet assistant still ticks and background lanes launch once.
  await scheduler.tickOnce(1_000);
  assert.equal(assistantTicks, 1);
  assert.equal(automationCalls, 1);
  assert.equal(knowledgeCalls, 1);

  // Second tick while background lanes are still running: must NOT overlap background lanes.
  await scheduler.tickOnce(2_000);
  assert.equal(assistantTicks, 2);
  assert.equal(automationCalls, 1);
  assert.equal(knowledgeCalls, 1);

  automationsGate.resolve();
  knowledgeGate.resolve();
  await scheduler.stop();

  assert.equal(scheduler.stats().errorCount, 5); // 2 plans + 2 jobs + 1 automations
  assert.deepEqual(
    errors.map((e) => e.step),
    ["botPlans", "botJobs", "botPlans", "botJobs", "botAutomations"],
  );

  // Can restart cleanly after stop() drains.
  scheduler.start();
  assert.equal(scheduler.stats().running, true);
  assert.equal(scheduler.stats().stopped, false);
  await scheduler.stop();
  assert.equal(scheduler.stats().running, false);
});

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

test("stop cancels both queued lanes before the first microtask and allows a new generation", async () => {
  const calls: string[] = [];
  const scheduler = new RoutineScheduler({
    proactive: { evaluateDueRoutines: async () => [] },
    botKnowledge: {
      tick: async () => {
        calls.push("knowledge");
      },
    },
    botAutomations: {
      tick: async () => {
        calls.push("automation");
      },
    },
  });
  const run = scheduler.tickOnce();
  await scheduler.stop();
  await run;
  assert.deepEqual(calls, []);
  scheduler.start();
  await scheduler.tickOnce();
  await scheduler.stop();
  assert.deepEqual(calls, ["automation", "knowledge"]);
});

test("stop inside a decision still drains the current tick", async () => {
  const gate = createDeferred<RoutineTriggerResult[]>();
  let stopped = false;
  const scheduler = new RoutineScheduler({
    proactive: {
      evaluateDueRoutines() {
        void scheduler.stop().then(() => {
          stopped = true;
        });
        return gate.promise;
      },
    },
  });
  const run = scheduler.tickOnce();
  await Promise.resolve();
  assert.equal(stopped, false);
  gate.resolve([]);
  await Promise.all([run, scheduler.stop()]);
  assert.equal(stopped, true);
  assert.equal(scheduler.stats().inFlight, false);
});
