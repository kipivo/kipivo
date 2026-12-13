import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createLocalUdsClient, readDaemonDiscovery } from "../../apps/cli/dist/uds-client.js";
import { startDaemon } from "../../packages/daemon/dist/index.js";

test("assistant decisions, approval-free read-only follow-ups, consent and restart", async (t) => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "ka-"));
  let daemon, rpc;
  const models = [];
  let evidenceOnly = false;
  let recalled = false,
    context = false;
  const server = http.createServer(async (req, res) => {
    const buf = [];
    for await (const chunk of req) buf.push(chunk);
    const { messages, model } = JSON.parse(Buffer.concat(buf));
    models.push(model);
    const system = messages[0].content;
    const outgoing = JSON.stringify(messages);
    if (outgoing.includes("Check outcomes"))
      evidenceOnly =
        outgoing.includes("Dependency status only") &&
        outgoing.includes("accepted") &&
        !outgoing.includes("Check release criteria") &&
        !outgoing.includes("Read only response");
    if (system.includes("Reviewed preferences") && system.includes("concise")) recalled = true;
    if (system.includes("Goal context") && system.includes("ship it")) context = true;
    const content =
      messages.length === 1 && messages[0].content === "Reply exactly KIPIVO_READY."
        ? "KIPIVO_READY"
        : model === "chat"
          ? "Read only response"
          : JSON.stringify(
              system.includes("Independently review")
                ? { notify: false }
                : system.includes("preferences only")
                  ? { notes: [] }
                  : {
                      action: "do",
                      reason: "Check progress",
                      suggestion: "Review tests",
                      notify: true,
                    },
            );
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(
      "data: " +
        JSON.stringify({
          id: "test",
          model,
          choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: "stop" }],
        }) +
        "\n\ndata: [DONE]\n\n",
    );
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await daemon?.stop();
    server.closeAllConnections();
    server.close();
    fs.rmSync(stateDir, { recursive: true, force: true });
  });
  const launch = async () => {
    daemon = await startDaemon({ stateDir, routineTickIntervalMs: 3600000 });
    rpc = createLocalUdsClient(readDaemonDiscovery(stateDir));
    await rpc.botPlans.session({
      source: "desktop",
      expiresAt: new Date(Date.now() + 3600000).toISOString(),
    });
  };
  fs.writeFileSync(
    path.join(stateDir, "secrets.vault.json"),
    JSON.stringify({ "chat.key": "test" }),
    { mode: 0o600 },
  );
  await launch();
  await rpc.providers.save({
    profiles: ["chat", "light"].map((name) => ({
      name,
      provider: "openai-compatible",
      baseUrl: "http://127.0.0.1:" + server.address().port + "/v1",
      modelId: name,
      secretKeyName: name + ".key",
    })),
  });
  const bot = await rpc.bots.create({ name: "Assistant", modelProfile: "chat" });
  const scope = { workspaceId: bot.workspaceId, botId: bot.id };
  const a = rpc.assistant;
  const initial = await a.report(scope);
  assert.equal(initial.policy.enabled, false);
  const signal = { ...scope, source: "local", summary: "Review release", nonce: "one" };
  await assert.rejects(a.post(signal));
  const light = initial.profiles.find((p) => p.name === "light");
  assert.ok(light.local && light.ready);
  const settings = {
    ...scope,
    confirm: true,
    policy: {
      ...initial.policy,
      enabled: true,
      follow: true,
      learn: true,
      notify: true,
      sources: ["local"],
      profile: light.name,
      revision: light.revision,
      quietFrom: 0,
      quietUntil: 0,
      limit: 2,
      hourly: 1,
    },
  };
  await a.configure(settings);
  await assert.rejects(a.configure(settings));
  const { goalId } = await rpc.goals.create({ ...scope, title: "ship it" });
  const event = await a.post({ ...signal, goalId });
  assert.equal((await a.post({ ...signal, goalId })).id, event.id);
  await assert.rejects(a.post({ ...signal, goalId, summary: "Changed" }));
  await assert.rejects(a.post({ ...signal, source: "other" }));
  const [report] = await Promise.all([a.scan(scope), a.scan(scope)]);
  assert.equal(report.events.length, 2);
  assert.equal(report.calls, 2);
  assert.ok(report.events.every((e) => e.via === "model"));
  assert.deepEqual(models, ["light", "light"]);
  assert.equal(report.goals[0].progress.length, 2);
  assert.equal(report.daily[0].progress, 2);
  assert.equal((await rpc.runs.list({ workspaceId: bot.workspaceId })).length, 0);
  const notice = { claim: true, active: false };
  assert.equal((await a.notices(notice)).length, 1);
  assert.equal((await a.notices(notice)).length, 0);
  const ask = {
    ...scope,
    goalId,
    requestId: randomUUID(),
    question: "Remember replies: concise",
    modelRevision: initial.profiles.find((p) => p.name === "chat").revision,
    confirm: true,
  };
  const { threadId } = await a.advance(ask);
  assert.equal(threadId, report.goals[0].threadId);
  await a.advance(ask);
  assert.ok(context);
  const scanned = await a.scan(scope);
  assert.equal(scanned.goals[0].progress.length, 3);
  const entry = scanned.insights[0];
  assert.equal(entry.state, "proposed");
  assert.equal(entry.source, "turn");
  const accept = {
    ...scope,
    id: entry.id,
    version: entry.version,
    action: "accept",
    confirm: true,
  };
  await a.learn(accept);
  await assert.rejects(a.learn(accept));
  await rpc.bots.ask({ ...scope, threadId, question: "Hello", requestId: randomUUID() });
  assert.ok(recalled);
  const manual = {
    ...scope,
    action: "save",
    scope: "bot",
    key: entry.key,
    text: "Detailed",
    confirm: true,
  };
  await assert.rejects(a.learn(manual));
  const changed = await a.learn({ ...manual, replaceId: entry.id, replaceVersion: 2 });
  assert.equal(changed.insights.find((e) => e.id === entry.id).state, "replaced");
  await a.post({ ...signal, nonce: "two" });
  assert.equal((await a.scan(scope)).events[0].via, "unavailable");
  assert.equal(models.filter((m) => m === "light").length, 2);
  await a.goal({ ...scope, goalId, state: "paused", confirm: true });
  await assert.rejects(a.advance({ ...ask, requestId: randomUUID() }));
  await rpc.botPlans.session({ source: "desktop", expiresAt: null });
  await assert.rejects(a.scan(scope));
  await daemon.stop();
  await launch();
  const persisted = await rpc.assistant.report(scope);
  assert.equal(persisted.goals[0].threadId, threadId);
  assert.equal(persisted.calls, 2);
  assert.equal(persisted.insights.length, 2);
  const api = rpc.assistant;
  const reviewer = { name: light.name, revision: light.revision };
  const config = {
    ...scope,
    confirm: true,
    policy: { ...persisted.policy, reviewer, limit: 6, profile: null, revision: null, hourly: 4 },
  };
  await api.configure(config);
  await api.post({ ...signal, nonce: "preference", summary: "Remember tests: use pnpm" });
  const reviewed = await api.scan(scope);
  assert.equal(reviewed.events[0].review, "hold");
  assert.equal(reviewed.events[0].delivery, "in_app");
  assert.equal(reviewed.insights[0].source, "event");
  const second = await rpc.bots.create({ name: "Other", modelProfile: "chat" });
  const other = { botId: second.id, workspaceId: second.workspaceId };
  await assert.rejects(api.goal({ ...other, goalId, state: "active", confirm: true }));
  await assert.rejects(rpc.goals.addTask({ ...other, goalId, title: "Not mine" }));
  await api.goal({ ...scope, goalId, state: "active", confirm: true });
  const task = await rpc.goals.addTask({ ...scope, goalId, title: "Smoke test" });
  const updated = await api.scan(scope);
  assert.equal(updated.goals[0].open, 1);
  assert.equal(updated.goals[0].threadId, threadId);
  const toggle = {
    ...scope,
    goalId,
    taskId: task.taskId,
    revision: task.revision,
    done: true,
    confirm: true,
  };
  assert.equal((await api.task(toggle)).goals[0].done, 1);
  await assert.rejects(api.task(toggle));
  const saved = await api.learn({ ...manual, scope: "account", key: "language", text: "Chinese" });
  const shared = saved.insights[0];
  assert.equal(shared.scope, "account");
  assert.deepEqual((await api.report(other)).insights, [shared]);
  await assert.rejects(
    api.learn({ ...manual, ...other, scope: "account", key: "language", text: "English" }),
  );
  await api.learn({
    ...other,
    action: "forget",
    id: shared.id,
    version: shared.version,
    confirm: true,
  });
  assert.equal(
    (await api.report(scope)).insights.some((e) => e.id === shared.id),
    false,
  );
  assert.equal(await api.digest({ active: true }), "skip");
  assert.equal(await api.digest({ active: false }), "send");
  assert.equal(await api.digest({ active: false }), "skip");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ka-bak-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const snapshot = await rpc.backup.create({ outputDir: dir });
  const copy = new DatabaseSync(snapshot.backupPath, { readOnly: true });
  try {
    assert.equal(
      copy
        .prepare(
          "SELECT count(*) AS n FROM bot_assistant WHERE kind IN ('policy','session','executor')",
        )
        .get().n,
      0,
    );
    assert.equal(
      copy
        .prepare(
          "SELECT count(*) AS n FROM bot_assistant WHERE kind='event' AND NOT json_extract(body,'$.read')",
        )
        .get().n,
      0,
    );
  } finally {
    copy.close();
  }
  assert.equal((await api.report(scope)).policy.enabled, true);
  const remember = async (question) =>
    rpc.bots.ask({ ...scope, question, requestId: randomUUID(), projectIds: [] });
  const declined = await remember("Remember lint: once per day");
  await rpc.botLibrary.decideMemory({ ...scope, turnId: declined.id, accept: false });
  const proposed = await remember("Remember files: avoid generated outputs");
  const beforeDecision = await api.scan(scope);
  assert.equal(
    beforeDecision.insights.some((i) => i.sourceId === declined.id),
    false,
  );
  assert.equal(
    beforeDecision.insights.some((i) => i.sourceId === proposed.id),
    true,
  );
  await rpc.botLibrary.decideMemory({ ...scope, turnId: proposed.id, accept: false });
  assert.equal(
    (await api.report(scope)).insights.some((i) => i.sourceId === proposed.id),
    false,
  );
  const conversation = randomUUID(),
    db = daemon.storage;
  for (let i = 0; i < 320; i++) {
    db.bots.append({
      ...scope,
      id: randomUUID(),
      threadId: conversation,
      requestId: randomUUID(),
      projectIds: [],
      question: i === 33 ? "Agreed: use pnpm" : "Question " + i,
      answer: "Response",
      references: [],
      runId: null,
      createdAt: new Date().toISOString(),
    });
  }
  const compactInput = { thread: conversation, projects: [], skip: [] };
  const compact = () => db.assistant.compact(bot, compactInput);
  const notes = compact();
  assert.ok(notes.length <= 24 && notes.some((n) => n.question.startsWith("Agreed")));
  assert.deepEqual(notes, compact());
  assert.equal(notes.at(-1).question, "Question 319");
  assert.equal(db.assistant.compact(second, compactInput).length, 0);
  const question = {
    ...scope,
    question: "check context",
    modelProfile: "chat",
    modelRevision: initial.profiles.find((p) => p.name === "chat").revision,
    threadId: conversation,
    requestId: randomUUID(),
    projectIds: [],
    attachments: [{ kind: "document", name: "note.txt", text: "attachment fixture" }],
  };
  const checkModel = {
    ...scope,
    modelRevision: initial.profiles.find((p) => p.name === "chat").revision,
    confirm: true,
  };
  const beforeProbe = models.length;
  await assert.rejects(api.probeModel({ ...checkModel, modelRevision: "0".repeat(64) }));
  assert.equal(models.length, beforeProbe);
  assert.equal(await api.probeModel(checkModel), "ready");
  assert.equal(models.length, beforeProbe + 1);
  const calls = models.length;
  const preview = await api.context(question);
  assert.deepEqual(preview.attachments, ["note.txt"]);
  assert.equal(preview.history, 6);
  assert.ok(preview.older > 0);
  assert.equal(preview.profile, "chat");
  assert.ok(!JSON.stringify(preview).includes("attachment fixture"));
  assert.equal(models.length, calls);
  await assert.rejects(
    rpc.bots.ask({ ...question, question: "edited", contextDigest: preview.digest }),
    /BOT_REQUEST_CONFLICT/,
  );
  assert.equal(models.length, calls);
  const sent = await rpc.bots.ask({ ...question, contextDigest: preview.digest });
  assert.equal(sent.answeredBy, "chat");
  // The first response may be lost after the turn was committed.
  const deliveredCalls = models.length;
  const replay = await rpc.bots.ask({ ...question, contextDigest: preview.digest });
  assert.equal(replay.id, sent.id);
  assert.ok(!("request_digest" in replay || "requestDigest" in replay));
  const reviewedQuestion = { ...question, contextDigest: preview.digest };
  for (const change of [
    { contextDigest: "0".repeat(64) },
    { contextDigest: undefined },
    { modelRevision: "0".repeat(64) },
    { modelRevision: undefined },
    { threadId: undefined },
    { attachments: undefined },
  ]) {
    await assert.rejects(rpc.bots.ask({ ...reviewedQuestion, ...change }), /BOT_REQUEST_CONFLICT/);
  }
  assert.equal((await rpc.bots.ask({ ...reviewedQuestion, smartSearch: false })).id, sent.id);
  assert.equal(models.length, deliveredCalls);
  await assert.rejects(
    rpc.bots.ask({ ...question, requestId: randomUUID(), contextDigest: preview.digest }),
    /BOT_REQUEST_CONFLICT/,
  );
  const configFlow = {
    ...scope,
    confirm: true,
    id: randomUUID(),
    version: 0,
    enabled: true,
    title: "Release",
    doneWhen: "Review complete",
    trigger: "plugin",
    source: "local",
    parallelism: 2,
    steps: [
      {
        id: "a",
        kind: "review",
        botId: second.id,
        prompt: "Check release criteria",
        dependsOn: [],
      },
      {
        id: "b",
        kind: "review",
        botId: bot.id,
        prompt: "Check outcomes",
        dependsOn: ["a"],
        includeChecks: true,
      },
    ],
  };
  await api.post({ ...signal, nonce: "before-workflow" });
  const flow = await api.saveWorkflow(configFlow);
  await assert.rejects(api.saveWorkflow(configFlow));
  await assert.rejects(
    api.saveWorkflow({
      ...configFlow,
      id: randomUUID(),
      steps: [{ ...configFlow.steps[0], dependsOn: ["a"] }],
    }),
  );
  assert.deepEqual(await api.workflows(other), []);
  const trigger = { ...signal, nonce: "workflow" };
  await api.post(trigger);
  await api.scan(scope);
  await api.post(trigger);
  await api.scan(scope);
  const flowDrafts = await rpc.botJobs.list(scope);
  assert.equal(flowDrafts.length, 1);
  const draft = flowDrafts[0];
  assert.equal(draft.status, "draft");
  assert.equal((await api.workflows(scope))[0].lastJobId, draft.id);
  assert.ok(!JSON.stringify(draft).includes(trigger.summary));
  await assert.rejects(api.results({ ...other, id: draft.id }));
  const manualInput = {
    ...scope,
    id: flow.id,
    version: flow.version,
    confirm: true,
    requestId: randomUUID(),
  };
  assert.deepEqual(await api.draftWorkflow(manualInput), await api.draftWorkflow(manualInput));
  const paused = await api.saveWorkflow({ ...flow, enabled: false, confirm: true });
  await assert.rejects(api.draftWorkflow(manualInput));
  await api.post({ ...signal, nonce: "disabled-flow" });
  await api.scan(scope);
  assert.equal((await rpc.botJobs.list(scope)).length, 2);
  await api.removeWorkflow({ ...scope, id: flow.id, version: paused.version, confirm: true });
  assert.deepEqual(await api.workflows(scope), []);
  const jobKey = { ...scope, id: draft.id };
  const jobAction = async (j, action, stepId) =>
    rpc.botJobs.act({
      ...jobKey,
      version: j.version,
      action,
      confirmDigest: j.digest,
      stepId,
      note: "checked",
    });
  const waitForStep = async (index) => {
    for (let i = 0; i < 100; i++) {
      const job = await rpc.botJobs.get(jobKey);
      if (job.status === "blocked" && job.steps[index].status === "review_ready") return job;
      await delay(20);
    }
    throw new Error("Review timeout");
  };
  await jobAction(draft, "start");
  await jobAction(await waitForStep(0), "accept", "a");
  const ready = await waitForStep(1);
  assert.ok(evidenceOnly);
  assert.deepEqual(
    (await api.results(jobKey)).map((r) => r.id),
    ["a", "b"],
  );
  await jobAction(ready, "accept", "b");
  const verifying = await rpc.botJobs.get(jobKey);
  assert.equal(verifying.status, "verifying");
  assert.equal((await jobAction(verifying, "complete")).status, "completed");
  const stale = await api.report(scope);
  await api.configure({ ...scope, confirm: true, policy: { ...stale.policy, enabled: false } });
  await assert.rejects(api.post({ ...signal, nonce: "disabled" }));
  await daemon.stop();
  await launch();
  const beforeReplay = models.length;
  assert.equal((await rpc.bots.ask(reviewedQuestion)).id, sent.id);
  await assert.rejects(
    rpc.bots.ask({ ...reviewedQuestion, contextDigest: undefined }),
    /BOT_REQUEST_CONFLICT/,
  );
  assert.equal(models.length, beforeReplay);
});

test(
  "custom executor uses the Runner approval digest and binds native sessions to one thread",
  { timeout: 20000 },
  async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ka-cli-")),
      stateDir = path.join(root, "data"),
      repo = path.join(root, "repo");
    fs.mkdirSync(stateDir);
    fs.mkdirSync(repo);
    const git = (...args) =>
      execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.org", ...args], {
        cwd: repo,
        stdio: "pipe",
      });
    git("init", "-b", "main");
    fs.writeFileSync(path.join(repo, "README"), "demo");
    git("add", "README");
    git("commit", "-m", "test");
    const manifest = path.join(stateDir, "assistant-plugins.json");
    const driver = {
      id: "fixture",
      label: "Demo",
      binary: "sh",
      args: ["-c", `printf '%s\\n' '{"session_id":"test_session","result":"KIPIVO_READY"}'`],
      resumeArgs: [
        "-c",
        `test "$0" = test_session && printf '%s\\n' '{"session_id":"test_session"}'`,
        "{session}",
      ],
    };
    fs.writeFileSync(manifest, JSON.stringify({ executors: [driver], sources: ["ci"] }));
    const daemon = await startDaemon({
      stateDir,
      runnerBinaryPath: path.resolve("target/debug/kipivod"),
    });
    t.after(async () => {
      await daemon.stop();
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    });
    const rpc = createLocalUdsClient(readDaemonDiscovery(stateDir));
    await rpc.providers.save({
      profiles: [
        {
          name: "demo",
          provider: "openai-compatible",
          modelId: "demo",
          baseUrl: "http://localhost.invalid/v1",
          secretKeyName: "missing",
        },
      ],
    });
    const bot = await rpc.bots.create({ name: "Example", modelProfile: "demo" });
    const workspaceId = bot.workspaceId,
      scope = { workspaceId, botId: bot.id };
    await rpc.botPlans.session({
      source: "desktop",
      expiresAt: new Date(Date.now() + 3600000).toISOString(),
    });
    const { policy } = await rpc.assistant.report(scope);
    await rpc.assistant.configure({
      ...scope,
      policy: { ...policy, enabled: true },
      confirm: true,
    });
    const bound = await rpc.bots.bindFolder({ ...scope, rootPath: repo, access: "write" });
    const projectId = bound.folders[0].id,
      thread = randomUUID();
    const prepare = async (threadId) => {
      const turnId = randomUUID();
      daemon.storage.bots.append({
        ...scope,
        id: turnId,
        threadId,
        requestId: randomUUID(),
        projectIds: [projectId],
        question: "test",
        answer: "demo",
        references: [],
        runId: null,
        createdAt: new Date().toISOString(),
      });
      const target = { ...scope, projectId, turnId };
      const options = await rpc.assistant.executors(target);
      assert.deepEqual(
        options.map((o) => o.id),
        ["codex", "claude", "opencode", "fixture"],
      );
      const selected = options.at(-1);
      return {
        ...target,
        executor: selected.id,
        revision: selected.revision,
        resume: selected.session,
        environment: "local",
        prompt: "Review 'one' and two",
        confirm: true,
      };
    };
    const run = async (input, probe = false, expected = "succeeded") => {
      const dispatch = () => (probe ? rpc.assistant.probe(input) : rpc.assistant.execute(input));
      const { runId } = await dispatch();
      let approval;
      for (let i = 0; i < 120 && !approval; i++) {
        approval = (await rpc.approvals.list({ workspaceId })).find((a) => a.runId === runId);
        if (!approval) await delay(30);
      }
      assert.ok(approval);
      assert.equal(approval.status, "pending");
      const signal = (await rpc.assistant.scan(scope)).events.find(
        (e) => e.runId === runId && e.kind === "approval",
      );
      assert.ok(signal);
      await assert.rejects(rpc.assistant.snooze({ ...scope, id: signal.id, minutes: 15 }));
      await rpc.assistant.dismissMany({ ...scope, ids: [signal.id] });
      const inbox = () => rpc.assistant.notices({ active: true, claim: false });
      assert.ok((await inbox()).some((e) => e.id === signal.id));
      const respond = (digest) =>
        rpc.commands.execute({
          v: 1,
          workspaceId,
          commandId: randomUUID(),
          nonce: randomUUID(),
          deviceId: "test",
          clientKind: "local",
          issuedAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 60000).toISOString(),
          body: {
            type: "approval.respond",
            approvalId: approval.id,
            digest,
            decision: "allow",
            scopeGrant: "once",
          },
        });
      assert.equal((await respond("a".repeat(64))).ok, false);
      assert.equal((await respond(approval.digest)).ok, true);
      for (let i = 0; i < 120; i++) {
        const r = daemon.storage.runs.get(runId);
        if (r.status === "succeeded" || r.status === "failed") break;
        await delay(30);
      }
      assert.equal(daemon.storage.runs.get(runId).status, expected);
      assert.ok(!(await inbox()).some((e) => e.id === signal.id));
      assert.equal(
        (await rpc.assistant.report(scope)).events.some(
          (e) => e.runId === runId && e.kind === "completed",
        ),
        false,
      );
      assert.equal((await dispatch()).runId, runId);
      return runId;
    };
    const first = await prepare(thread);
    assert.equal(first.resume, false);
    await assert.rejects(rpc.assistant.execute({ ...first, resume: true }));
    await assert.rejects(rpc.assistant.execute({ ...first, revision: "mismatch" }));
    const probe = { ...first, requestId: randomUUID() };
    await assert.rejects(rpc.assistant.probe({ ...probe, revision: "changed" }));
    const probeId = await run(probe, true);
    assert.equal((await rpc.assistant.health({ ...scope, runId: probeId })).result, "ready");
    assert.equal((await rpc.assistant.executors(first)).at(-1).probeRunId, probeId);
    assert.equal((await prepare(thread)).resume, false);
    const actual = await run(first);
    await assert.rejects(rpc.assistant.health({ ...scope, runId: actual }));
    const second = await prepare(thread);
    assert.equal(second.resume, true);
    assert.equal((await prepare(randomUUID())).resume, false);
    await run(second);
    for (const [expected, options] of [
      ["unverified", { args: ["-c", "echo started"] }],
      ["auth", { args: ["-c", "echo 'Login required' >&2; exit 1"] }],
      ["missing", { binary: "unavailable-kipivo-test", args: [] }],
    ]) {
      fs.writeFileSync(
        manifest,
        JSON.stringify({ executors: [{ ...driver, ...options }], sources: ["ci"] }),
      );
      const target = await prepare(randomUUID());
      const probeRun = await run({ ...target, requestId: randomUUID() }, true, "failed");
      const health = await rpc.assistant.health({ ...scope, runId: probeRun });
      assert.equal(health.result, expected);
    }
    assert.equal(fs.readFileSync(path.join(repo, "README"), "utf8"), "demo");
    const db = daemon.storage;
    await rpc.providers.save({
      profiles: [
        {
          name: "demo",
          modelId: "demo",
          baseUrl: "http://127.0.0.1:1/v1",
          provider: "openai-compatible",
          secretKeyName: "missing",
        },
      ],
    });
    const seed = async (blocked) => {
      const { turnId } = await prepare(thread);
      const taskId = randomUUID(),
        runId = randomUUID(),
        now = new Date(Date.now() - 10000).toISOString();
      const dates = {
        workspaceId,
        projectId,
        createdAt: now,
        updatedAt: now,
        version: 1,
        modelProfile: "demo",
        modelSelectionMode: "pinned",
      };
      db.tasks.insert({ ...dates, id: taskId, prompt: "fixture" });
      db.runs.insert({
        ...dates,
        taskId,
        id: runId,
        environment: "local",
        executionId: randomUUID(),
        status: "interrupted",
        retryBlocked: blocked,
        executorMode: "api",
        parentRunId: null,
        forkFromCheckpointId: null,
      });
      db.bots.attachRun(db.bots.find(bound, "id", turnId), runId);
      return runId;
    };
    const denied = await seed(true);
    const runId = await seed(false);
    const checkpointId = randomUUID();
    db.checkpoints.insert({
      workspaceId,
      id: checkpointId,
      runId,
      commitSha: git("rev-parse", "HEAD").toString().trim(),
      label: "Before",
      createdAt: new Date().toISOString(),
    });
    const rows = await rpc.assistant.recovery(scope);
    assert.equal(rows.find((r) => r.runId === denied).blocked, "unsafe");
    const row = rows.find((r) => r.runId === runId);
    assert.equal(row.blocked, undefined);
    const request = { ...scope, runId, revision: row.revision, checkpointId, confirm: true };
    await assert.rejects(rpc.assistant.recover({ ...request, checkpointId: randomUUID() }));
    await assert.rejects(rpc.assistant.recover({ ...request, revision: "stale" }));
    const progress = (await rpc.botWorkbench.choices({}))[0].progress;
    assert.ok(progress.failed >= 2);
    const fork = await rpc.assistant.recover(request);
    assert.equal(db.runs.get(fork.runId).parentRunId, runId);
    assert.equal(db.runs.get(fork.runId).forkFromCheckpointId, checkpointId);
    assert.equal(db.bots.find(bound, "run_id", fork.runId).threadId, thread);
    await assert.rejects(rpc.assistant.recover(request));
  },
);

test("inbox deferrals survive restart, respect quiet hours and cannot dismiss unrelated events", async (t) => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "ka-inbox-"));
  let daemon, rpc;
  t.after(async () => {
    await daemon?.stop();
    fs.rmSync(stateDir, { recursive: true, force: true });
  });
  async function launch() {
    daemon = await startDaemon({ stateDir, routineTickIntervalMs: 3600000 });
    rpc = createLocalUdsClient(readDaemonDiscovery(stateDir));
    await rpc.botPlans.session({
      source: "desktop",
      expiresAt: new Date(Date.now() + 3600000).toISOString(),
    });
  }
  await launch();
  await rpc.providers.save({
    profiles: [
      {
        name: "demo",
        provider: "openai-compatible",
        modelId: "demo",
        baseUrl: "http://localhost.invalid/v1",
        secretKeyName: "missing",
      },
    ],
  });
  const bot = await rpc.bots.create({ name: "Helper", modelProfile: "demo" });
  const scope = { botId: bot.id, workspaceId: bot.workspaceId };
  const a = () => rpc.assistant;
  const initial = (await a().report(scope)).policy;
  const settings = {
    ...initial,
    enabled: true,
    notify: true,
    hourly: 5,
    quietFrom: 0,
    quietUntil: 0,
    sources: ["local"],
  };
  await a().configure({ ...scope, policy: settings, confirm: true });
  const post = (nonce) => a().post({ ...scope, nonce, summary: "Build " + nonce, source: "local" });
  const first = await post("a");
  await assert.rejects(a().snooze({ ...scope, id: first.id, minutes: 15 }));
  await a().scan(scope);
  const poll = () => a().notices({ active: false, claim: true, includeUnclaimed: true });
  const [link] = await poll();
  assert.equal(link.claimed, true);
  assert.equal(link.botName, bot.name);
  assert.equal(link.subject, first.subject);
  assert.equal((await poll())[0].claimed, false);
  const later = await a().snooze({ ...scope, id: first.id, minutes: 15 });
  assert.ok(Date.parse(later.events[0].remindAt) > Date.now());
  await daemon.stop();
  await launch();
  assert.deepEqual(await poll(), []);
  const second = await post("b");
  const other = await post("c");
  await a().scan(scope);
  const after = await a().dismissMany({ ...scope, ids: [first.id, second.id] });
  assert.equal(after.events.find((e) => e.id === first.id).read, false);
  assert.equal(after.events.find((e) => e.id === second.id).read, true);
  assert.equal(after.events.find((e) => e.id === other.id).read, false);
  await a().snooze({ ...scope, id: other.id, minutes: 60 });
  await a().snooze({ ...scope, id: other.id, minutes: 0 });
  assert.deepEqual(
    (await poll()).map((e) => [e.id, e.claimed]),
    [[other.id, false]],
  );
  const store = daemon.storage.assistant;
  const change = (id, fields) =>
    store.put(bot, { kind: "event", id, body: { ...store.get(bot, "event", id), ...fields } });
  const hour = new Date().getHours();
  const quiet = await a().configure({
    ...scope,
    policy: { ...after.policy, quietFrom: hour, quietUntil: (hour + 2) % 24 },
    confirm: true,
  });
  change(first.id, { remindAt: new Date(Date.now() - 100).toISOString() });
  assert.equal((await poll()).find((e) => e.id === first.id).claimed, false);
  assert.equal(store.get(bot, "event", first.id).delivery, "deferred");
  await a().configure({
    ...scope,
    policy: { ...settings, version: quiet.policy.version },
    confirm: true,
  });
  assert.equal((await poll()).find((e) => e.id === first.id).claimed, true);
  assert.equal((await poll()).find((e) => e.id === first.id).claimed, false);
  change(first.id, { at: new Date(Date.now() - 86400001).toISOString() });
  assert.ok(!(await poll()).some((e) => e.id === first.id));
  await assert.rejects(a().snooze({ ...scope, id: first.id, minutes: 15 }));
  assert.equal((await a().report(scope)).calls, 0);
});

async function routineFixture(t, decide) {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "ka-routines-"));
  let daemon, rpc;
  t.after(async () => {
    await daemon?.stop();
    fs.rmSync(stateDir, { recursive: true, force: true });
  });
  async function launch() {
    daemon = await startDaemon({
      stateDir,
      routineTickIntervalMs: 3_600_000,
      decisionProvider: {
        async decide(context) {
          await decide?.();
          return context.questions.map(({ requestId, eventId, targetGoalId }) => ({
            requestId,
            eventId,
            targetGoalId,
            action: "do",
            reason: "Due",
          }));
        },
      },
    });
    rpc = createLocalUdsClient(readDaemonDiscovery(stateDir));
    await rpc.botPlans.session({
      source: "desktop",
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
  }
  await launch();
  await rpc.providers.save({
    profiles: [
      {
        name: "demo",
        provider: "openai-compatible",
        modelId: "demo",
        baseUrl: "http://localhost.invalid/v1",
        secretKeyName: "missing",
      },
    ],
  });
  const bot = await rpc.bots.create({ name: "Helper", modelProfile: "demo" });
  const scope = { workspaceId: bot.workspaceId, botId: bot.id };
  const { policy } = await rpc.assistant.report(scope);
  await rpc.assistant.configure({ ...scope, confirm: true, policy: { ...policy, enabled: true } });
  const { goalId } = await rpc.goals.create({ ...scope, title: "Review" });
  return {
    get daemon() {
      return daemon;
    },
    dbPath: path.join(stateDir, "core.db"),
    create(name, intervalSeconds = 600) {
      return daemon.proactive.createRoutine({
        workspaceId: bot.workspaceId,
        goalId,
        name,
        intervalSeconds,
        prompt: "Review",
      });
    },
    async subjects() {
      return (await rpc.assistant.report(scope)).events
        .filter((e) => e.kind === "routine")
        .map((e) => e.subject)
        .sort();
    },
    async restart() {
      await daemon.stop();
      await launch();
    },
  };
}

test("shutdown during a decision preserves the occurrence and restart delivers exactly once", async (t) => {
  const started = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const f = await routineFixture(t, () => {
    started.resolve();
    return resume.promise;
  });
  const routine = f.create("Retry");
  const now = Date.parse(routine.nextRunAt);
  const tick = f.daemon.scheduler.tickOnce(now);
  await started.promise;
  const stop = f.daemon.stop();
  resume.resolve();
  assert.equal(f.daemon.scheduler.stats().stopped, true);
  assert.deepEqual(await tick, []);
  await stop;
  await f.restart();
  assert.deepEqual(await f.subjects(), []);
  assert.deepEqual(f.daemon.storage.routines.listDue(routine.nextRunAt), [routine]);
  const results = await Promise.all([
    f.daemon.scheduler.tickOnce(now),
    f.daemon.proactive.evaluateDueRoutines(now + 1),
  ]);
  assert.equal(results.flat().length, 1);
  await f.restart();
  assert.deepEqual(await f.daemon.scheduler.tickOnce(now + 2), []);
  assert.deepEqual(await f.subjects(), ["Retry"]);
});

test("one failed decision does not discard earlier reminders or block later ones", async (t) => {
  let attempts = 0;
  const f = await routineFixture(t, () => {
    if (++attempts === 2) throw new Error("Temporary decision failure");
  });
  f.create("First", 600);
  f.create("Second", 610);
  const last = f.create("Third", 620);
  const now = Date.parse(last.nextRunAt);
  assert.equal((await f.daemon.scheduler.tickOnce(now)).length, 2);
  assert.equal(f.daemon.scheduler.stats().errorCount, 1);
  assert.deepEqual(await f.subjects(), ["First", "Third"]);
  await f.restart();
  assert.deepEqual(
    f.daemon.storage.routines.listDue(last.nextRunAt).map((r) => r.name),
    ["Second"],
  );
  assert.equal((await f.daemon.scheduler.tickOnce(now)).length, 1);
  assert.deepEqual(await f.subjects(), ["First", "Second", "Third"]);
});

test("an inbox write failure rolls back the routine schedule in SQLite", async (t) => {
  const f = await routineFixture(t);
  const routine = f.create("Rollback");
  const now = Date.parse(routine.nextRunAt);
  const db = new DatabaseSync(f.dbPath);
  try {
    db.exec(`CREATE TRIGGER fail_inbox AFTER INSERT ON bot_assistant WHEN NEW.kind='event'
      BEGIN SELECT RAISE(ABORT, 'Simulated inbox failure'); END`);
    assert.deepEqual(await f.daemon.scheduler.tickOnce(now), []);
    assert.equal(f.daemon.scheduler.stats().errorCount, 1);
    db.exec("DROP TRIGGER fail_inbox");
  } finally {
    db.close();
  }
  await f.restart();
  assert.deepEqual(await f.subjects(), []);
  assert.deepEqual(f.daemon.storage.routines.listDue(routine.nextRunAt), [routine]);
  await f.daemon.scheduler.tickOnce(now);
  assert.deepEqual(await f.subjects(), ["Rollback"]);
});
