// Run from the workspace root with Node 24 after pnpm check.
// node tests/integration/bot-soak.mjs REPORT_DIR [seconds=86400] [interval=60]
// All activity uses synthetic folders, an isolated daemon and a loopback model.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createLocalUdsClient, readDaemonDiscovery } from "../../apps/cli/dist/uds-client.js";
import { startDaemon } from "../../packages/daemon/dist/index.js";

const [, , report, seconds = "86400", interval = "60"] = process.argv;
assert(report && Number.isSafeInteger(+seconds) && +seconds > 0 && +seconds <= 259200);
assert(Number.isSafeInteger(+interval) && +interval >= 1 && +interval <= 300);
fs.mkdirSync(report, { mode: 0o700 });
const root = fs.mkdtempSync(path.join(os.tmpdir(), "kp-soak-"));
const stateDir = path.join(root, "state");
fs.mkdirSync(stateDir);
const stats = {
  pid: process.pid,
  start: new Date().toISOString(),
  seconds: +seconds,
  interval: +interval,
  cycles: 0,
  turns: 0,
  requests: 0,
  checks: 0,
  backups: 0,
  gaps: 0,
  maxGapMs: 0,
  peakRss: 0,
  maxCycleMs: 0,
  status: "starting",
};
function save() {
  const tmp = path.join(report, "status.tmp");
  fs.writeFileSync(tmp, JSON.stringify({ ...stats, updated: new Date().toISOString() }, null, 2));
  fs.renameSync(tmp, path.join(report, "status.json"));
}
save();
const server = http.createServer(async (req, res) => {
  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const { messages, model } = JSON.parse(Buffer.concat(chunks));
    const marker = messages.at(-1).content.match(/bot(\d+)turn(\d+)$/);
    assert(marker);
    const history = messages.filter((m) => m.role === "assistant");
    const turn = Number(marker[2]);
    assert.equal(history.length, Math.min(turn, 6));
    history.forEach((m, index) =>
      assert.equal(m.content, "bot" + marker[1] + "turn" + (turn - history.length + index)),
    );
    stats.requests++;
    res.writeHead(200, { "content-type": "text/event-stream" });
    const delta = { role: "assistant", content: marker[0] };
    res.end(
      "data: " +
        JSON.stringify({
          id: "local",
          model,
          choices: [{ index: 0, delta, finish_reason: "stop" }],
        }) +
        "\n\ndata: [DONE]\n\n",
    );
  } catch {
    res.writeHead(400, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { message: "Invalid synthetic context" } }));
  }
});
const stop = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => stop.abort());
let daemon;
let stage = "start";
const guard = setInterval(() => {
  if (stage !== "idle" && performance.now() - lastProgress > 180000) {
    stats.status = "stalled";
    stats.stage = stage;
    save();
    process.exit(2);
  }
}, 30000);
let lastProgress = performance.now();
try {
  await new Promise((resolve, reject) =>
    server.once("error", reject).listen(0, "127.0.0.1", resolve),
  );
  fs.writeFileSync(
    path.join(stateDir, "secrets.vault.json"),
    JSON.stringify({ "test.key": "fixture" }),
    { mode: 0o600 },
  );
  const runnerBinaryPath = path.join(root, "kipivod");
  fs.copyFileSync(path.resolve("target/debug/kipivod"), runnerBinaryPath);
  const options = {
    stateDir,
    runnerBinaryPath,
    routineTickIntervalMs: 10000,
  };
  daemon = await startDaemon(options);
  const connect = () => createLocalUdsClient(readDaemonDiscovery(stateDir));
  const rpc = connect();
  const start = Date.now(),
    end = start + Number(seconds) * 1000;
  stats.deadline = new Date(end).toISOString();
  await rpc.botPlans.session({
    source: "desktop",
    expiresAt: new Date(end + 600000).toISOString(),
  });
  await rpc.providers.save({
    profiles: ["a", "b"].map((name) => ({
      name,
      modelId: name,
      provider: "openai-compatible",
      secretKeyName: "test.key",
      baseUrl: "http://127.0.0.1:" + server.address().port + "/v1",
    })),
  });
  const bots = [];
  for (let i = 0; i < 3; i++) {
    const bot = await rpc.bots.create({ name: "Fixture " + i, modelProfile: "a" });
    bots.push({ workspaceId: bot.workspaceId, botId: bot.id });
  }
  const models = (await rpc.botWorkbench.choices({}))[0].models;
  const folder = path.join(root, "folder");
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, "test.md"), "fixture");
  const projectId = (await rpc.bots.bindFolder({ ...bots[0], rootPath: folder, access: "read" }))
    .folders[0].id;
  let plan;
  let previous = start;
  let nextBackup = start;
  let cpu = process.cpuUsage();
  const seen = new Map();
  stats.status = "running";
  const step = Number(interval) * 1000;
  do {
    const now = Date.now();
    const gap = now - previous;
    if (gap > step * 1.5) stats.gaps++;
    stats.maxGapMs = Math.max(stats.maxGapMs, gap);
    previous = now;
    lastProgress = performance.now();
    stage = "health";
    assert((await connect().health()).runnerConnected);
    assert((await rpc.botWorkbench.snapshot({ watchProjects: true })).background);
    stage = "chat";
    const cycle = stats.cycles;
    await Promise.all(
      bots.map(async (scope, i) => {
        const profile = models[(cycle + i) % 2];
        const question = "bot" + i + "turn" + cycle;
        const input = {
          ...scope,
          question,
          requestId: randomUUID(),
          projectIds: [],
          modelProfile: profile.name,
          modelRevision: profile.modelRevision,
        };
        const turn = await rpc.bots.ask(input);
        assert.equal(turn.answer, question);
        assert.equal(turn.answeredBy, profile.name);
        if (scope.threadId) assert.equal(turn.threadId, scope.threadId);
        else scope.threadId = turn.threadId;
        if (cycle % 10 === 0) assert.equal((await rpc.bots.ask(input)).id, turn.id);
        assert.equal((await rpc.bots.history(scope)).at(-1).id, turn.id);
        stats.turns++;
      }),
    );
    assert.equal(stats.turns, stats.requests);
    stage = "plan";
    plan ??= await rpc.botPlans.create({
      ...bots[0],
      projectId,
      name: "Local",
      goalId: null,
      notify: false,
      quietHours: null,
      schedule: { kind: "interval", intervalSeconds: 300, timeZone: "UTC" },
    });
    const receipts = await rpc.botPlans.history({ ...bots[0], id: plan.id });
    for (const r of receipts) {
      assert.notEqual(r.status, "failed");
      if (seen.has(r.scheduledFor)) assert.equal(seen.get(r.scheduledFor), r.id);
      seen.set(r.scheduledFor, r.id);
    }
    stats.checks = seen.size;
    if (now >= nextBackup) {
      stage = "snapshot";
      const snapshot = await rpc.backup.create();
      assert((await rpc.backup.verify({ backupDbPath: snapshot.backupPath })).ok);
      stats.backups++;
      nextBackup = now + 3600000;
    }
    const memory = process.memoryUsage();
    const used = process.cpuUsage(cpu);
    cpu = process.cpuUsage();
    const dbBytes = ["core.db", "core.db-wal"].reduce(
      (sum, f) => sum + (fs.statSync(path.join(stateDir, f), { throwIfNoEntry: false })?.size ?? 0),
      0,
    );
    const cycleMs = Date.now() - now;
    stats.cycles++;
    stats.maxCycleMs = Math.max(stats.maxCycleMs, cycleMs);
    stats.peakRss = Math.max(stats.peakRss, memory.rss);
    const sample = {
      at: new Date().toISOString(),
      gap,
      cycleMs,
      rss: memory.rss,
      heap: memory.heapUsed,
      cpuUs: used.user + used.system,
      dbBytes,
    };
    fs.appendFileSync(path.join(report, "samples.jsonl"), JSON.stringify(sample) + "\n");
    save();
    stage = "idle";
    lastProgress = performance.now();
    await delay(Math.max(0, Math.min(now + step, end) - Date.now()), undefined, {
      signal: stop.signal,
    });
    lastProgress = performance.now();
  } while (Date.now() < end);
  stage = "recovery";
  await daemon.stop();
  daemon = await startDaemon(options);
  const restored = connect();
  assert((await restored.health()).runnerConnected);
  for (const [i, scope] of bots.entries()) {
    let before,
      count = 0;
    do {
      const page = await restored.bots.history({ ...scope, before });
      if (!page.length) break;
      before = page[0].id;
      for (const entry of page.reverse())
        assert.equal(entry.answer, "bot" + i + "turn" + (stats.cycles - 1 - count++));
    } while (count < stats.cycles);
    assert.equal(count, stats.cycles);
  }
  stats.recovered = true;
  stats.status =
    stats.gaps ||
    stats.cycles < Math.floor(+seconds / +interval) ||
    stats.checks < Math.floor((+seconds - 20) / 300)
      ? "incomplete"
      : "passed";
  if (stats.status !== "passed") process.exitCode = 2;
} catch (error) {
  stats.status = stop.signal.aborted ? "stopped" : "failed";
  stats.stage = stage;
  stats.error = /^[A-Z_]+$/.test(error.code) ? error.code : error.name;
  stats.line = error.stack?.match(/bot-soak\.mjs:(\d+)/)?.[1];
  process.exitCode = 1;
} finally {
  clearInterval(guard);
  try {
    await daemon?.stop();
    server.closeAllConnections();
    server.close();
    fs.rmSync(root, { recursive: true, maxRetries: 4 });
  } finally {
    save();
    console.log(JSON.stringify(stats));
  }
}
