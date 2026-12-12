import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { createCloudApiApp } from "../../apps/api/.cache/test-dist/app.js";
import { StatelessRelayHub } from "../../apps/api/.cache/test-dist/relay/hub.js";
import { runCli } from "../../apps/cli/dist/cli-runner.js";
import { createLocalUdsClient, readDaemonDiscovery } from "../../apps/cli/dist/uds-client.js";
import { startDaemon } from "../../packages/daemon/dist/index.js";

test(
  "project Bot: persistent chat, encrypted CLI relay, scoped handoff and approval",
  { timeout: 35000 },
  async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "kb-"));
    const stateDir = path.join(root, "host"),
      peerDir = path.join(root, "peer"),
      repo = path.join(root, "repo");
    for (const dir of [stateDir, peerDir, repo]) fs.mkdirSync(dir);
    const git = (...args) =>
      execFileSync("git", ["-c", "user.name=Bot", "-c", "user.email=bot@example.org", ...args], {
        cwd: repo,
        stdio: "pipe",
      });
    git("init", "-b", "main");
    fs.writeFileSync(path.join(repo, "demo.ts"), "export const botFixture = 42;");
    git("add", "demo.ts");
    git("commit", "-m", "fixture");
    fs.writeFileSync(path.join(repo, "private.ts"), "botFixture neverSent");
    const requests = [],
      frames = [];
    const sessions = [];
    const app = createCloudApiApp({
      relayHub: new StatelessRelayHub({ onForwarded: (env) => frames.push(env) }),
    });
    const server = http.createServer(async (req, res) => {
      if (req.url === "/v1/chat/completions") {
        const parts = [];
        for await (const piece of req) parts.push(piece);
        const body = JSON.parse(Buffer.concat(parts));
        // Only the model endpoint is simulated. Pi chooses the tool path and Core handles its approval.
        const task = Boolean(body.tools?.length);
        const invoke = task && !body.messages.some((message) => message.role === "tool");
        if (!task) requests.push(body);
        if (invoke) {
          const input = JSON.stringify(body.messages.filter((message) => message.role === "user"));
          sessions.push(
            input.includes("local task")
              ? "local task"
              : input.includes("reviewed task")
                ? "reviewed task"
                : "unexpected",
          );
        }
        const content = task
          ? sessions.length === 1
            ? "written"
            : "declined"
          : "fixture-answer-" + requests.length;
        const delta = invoke
          ? {
              role: "assistant",
              tool_calls: [
                {
                  index: 0,
                  id: "call_fixture",
                  type: "function",
                  function: {
                    name: "bash",
                    arguments: JSON.stringify({ cmd: "printf reviewed > result.txt" }),
                  },
                },
              ],
            }
          : { role: "assistant", content };
        res.writeHead(200, { "content-type": "text/event-stream" });
        for (const choice of [
          {
            index: 0,
            delta,
            finish_reason: null,
          },
          { index: 0, delta: {}, finish_reason: invoke ? "tool_calls" : "stop" },
        ]) {
          res.write(
            "data: " +
              JSON.stringify({
                id: "chatcmpl-test",
                object: "chat.completion.chunk",
                created: 1,
                model: body.model,
                choices: [choice],
              }) +
              "\n\n",
          );
        }
        res.end("data: [DONE]\n\n");
        return;
      }
      const controller = new AbortController();
      res.on("close", () => controller.abort());
      const response = await app.fetch(
        new Request(apiUrl + req.url, {
          method: req.method,
          headers: req.headers,
          signal: controller.signal,
          ...(req.method === "POST" ? { body: Readable.toWeb(req), duplex: "half" } : {}),
        }),
      );
      res.writeHead(response.status, Object.fromEntries(response.headers));
      if (response.body) Readable.fromWeb(response.body).pipe(res);
      else res.end();
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const apiUrl = "http://127.0.0.1:" + server.address().port;
    let daemon, stop;
    t.after(async () => {
      await stop?.();
      await daemon?.stop();
      server.closeAllConnections();
      server.close();
      fs.rmSync(root, { recursive: true, force: true });
    });
    const signup = await fetch(apiUrl + "/api/auth/sign-up/email", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Bot User", email: "bot@example.org", password: randomUUID() }),
    });
    const accessToken = signup.headers.get("x-kipivo-access-token");
    assert.ok(accessToken);
    for (const dir of [stateDir, peerDir])
      fs.writeFileSync(
        path.join(dir, "auth.json"),
        JSON.stringify({
          apiUrl,
          accessToken,
          user: { id: "user" },
          verifiedAt: Date.now(),
          expiresAt: new Date(Date.now() + 3600000).toISOString(),
        }),
        { mode: 0o600 },
      );
    const skillDir = path.join(root, ".agents", "skills", "selected");
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(
      path.join(skillDir, "SKILL.md"),
      "---\nname: demo-guide\ndescription: Test guide\n---\nOnly selected guidance",
    );
    const options = {
      projectRootForSkills: root,
      stateDir,
      runnerBinaryPath: path.resolve("target/debug/kipivod"),
    };
    daemon = await startDaemon(options);
    let rpc = createLocalUdsClient(readDaemonDiscovery(stateDir));
    await rpc.providers.save({
      profiles: [
        {
          name: "demo",
          provider: "openai-compatible",
          modelId: "demo",
          secretKeyName: "demo.key",
          baseUrl: apiUrl + "/v1",
        },
      ],
    });
    fs.writeFileSync(
      path.join(stateDir, "secrets.vault.json"),
      JSON.stringify({ "demo.key": "example" }),
      { mode: 0o600 },
    );
    async function cli(dir, ...args) {
      let out;
      await runCli([...args, "--state-dir", dir, "--json"], {
        stdout: (s) => (out = s),
        stderr: () => {},
        signal: AbortSignal.timeout(6000),
      });
      if (!out) return null;
      const rows = out.split("\n").map((line) => JSON.parse(line));
      return rows.length === 1 ? rows[0] : rows;
    }
    const bot = await cli(stateDir, "bot", "create", "--name", "Helper", "--skills", "demo-guide");
    const { workspaceId } = bot;
    assert.deepEqual(bot.folders, []);
    assert.deepEqual(await rpc.workspaces.list(), []);
    assert.equal(bot.modelProfile, "demo");
    const ws = ["--workspace", workspaceId];
    const bound = await cli(
      stateDir,
      "bot",
      "bind",
      "--bot",
      bot.id,
      "--root",
      repo,
      "--access",
      "write",
    );
    const project = bound.folders[0];
    const scope = [...ws, "--bot", bot.id];
    await cli(stateDir, "bot", "remember", ...scope, "--memory", "Use short sentences");
    const ask = [
      "bot",
      "ask",
      ...scope,
      "--request-id",
      randomUUID(),
      "--search",
      "botFixture",
      "--message",
      "Explain the fixture",
    ];
    const first = await cli(stateDir, ...ask);
    assert.equal(first.references[0].path, "demo.ts");
    assert.equal(first.references[0].line, 1);
    assert.equal(first.answer, "fixture-answer-1");
    assert.equal((await cli(stateDir, ...ask)).id, first.id);
    await assert.rejects(
      cli(stateDir, ...ask.slice(0, -1), "changed question"),
      /BOT_REQUEST_CONFLICT/,
    );
    assert.equal(requests.length, 1);
    assert.match(JSON.stringify(requests[0]), /Use short sentences/);
    assert.match(JSON.stringify(requests[0]), /Only selected guidance/);
    assert.match(JSON.stringify(requests[0]), /botFixture = 42/);
    assert.doesNotMatch(JSON.stringify(requests[0]), /neverSent/);
    assert.equal(requests[0].tools?.length ?? 0, 0);
    await daemon.stop();
    daemon = await startDaemon(options);
    rpc = createLocalUdsClient(readDaemonDiscovery(stateDir));
    const thread = ["--thread", first.threadId];
    assert.equal((await cli(stateDir, "bot", "history", ...scope, ...thread)).id, first.id);
    // Run the local-only flow with no device registration or relay connection.
    const localRun = await cli(
      stateDir,
      "bot",
      "run",
      "--project",
      project.id,
      ...scope,
      "--turn",
      first.id,
      "--prompt",
      "local task",
      "--confirm",
    );
    const history = () =>
      rpc.bots.history({ workspaceId, botId: bot.id, threadId: first.threadId });
    for (let i = 0; i < 100 && !(await rpc.approvals.list({ workspaceId })).length; i++)
      await delay(50);
    const pending = (await rpc.approvals.list({ workspaceId }))[0];
    assert.equal(pending.runId, localRun.runId);
    await assert.rejects(
      cli(stateDir, "bot", "unbind", ...scope, "--project", project.id),
      /BOT_BUSY/,
    );
    assert.equal((await history())[0].run.environment, "local");
    assert.equal((await history())[0].run.status, "awaiting_approval");
    const preview = { workspaceId, id: pending.id, digest: pending.digest };
    assert.equal(await rpc.approvals.preview(preview), "printf reviewed > result.txt");
    const details = await cli(
      stateDir,
      "approval",
      "preview",
      ...ws,
      "--approval",
      pending.id,
      "--digest",
      pending.digest,
    );
    assert.equal(details.preview, "printf reviewed > result.txt");
    const deniedGrant = await cli(
      stateDir,
      "approval",
      "respond",
      ...ws,
      "--approval",
      pending.id,
      "--digest",
      pending.digest,
      "--decision",
      "allow",
      "--scope",
      "run",
    );
    assert.equal(deniedGrant.code, "UNAUTHORIZED_SCOPE");
    assert.equal(await rpc.approvals.preview({ ...preview, workspaceId: "ws_other" }), null);
    assert.equal(await rpc.approvals.preview({ ...preview, digest: "0".repeat(64) }), null);
    assert.doesNotMatch(JSON.stringify(await history()), /printf reviewed/);
    await cli(
      stateDir,
      "approval",
      "respond",
      ...ws,
      "--approval",
      pending.id,
      "--digest",
      pending.digest,
      "--decision",
      "allow",
    );
    assert.equal(await rpc.approvals.preview(preview), null);
    for (let i = 0; i < 100 && !(await history())[0].run.summary; i++) await delay(50);
    const completed = (await history())[0].run;
    assert.equal(completed.id, localRun.runId);
    assert.equal(completed.status, "succeeded");
    assert.equal(completed.summary, "written");
    assert.equal("worktreePath" in completed, false);
    assert.equal(fs.existsSync(path.join(repo, "result.txt")), false);
    const worktree = (await rpc.runs.list({ workspaceId }))[0].worktreePath;
    assert.equal(fs.readFileSync(path.join(worktree, "result.txt"), "utf8"), "reviewed");
    await daemon.stop();
    daemon = await startDaemon(options);
    rpc = createLocalUdsClient(readDaemonDiscovery(stateDir));
    assert.equal(
      (await cli(stateDir, "bot", "history", ...scope, ...thread)).run.summary,
      "written",
    );
    const host = await cli(stateDir, "host", "identity"),
      peer = await cli(peerDir, "host", "identity");
    assert.deepEqual(await cli(peerDir, "host", "identity"), peer);
    const remote = (...args) =>
      cli(
        peerDir,
        ...args,
        "--host",
        host.relayUrl,
        "--host-id",
        host.deviceId,
        "--host-pubkey",
        host.publicKey,
      );
    async function publish(...grants) {
      const controller = new AbortController();
      const { promise, resolve, reject } = Promise.withResolvers();
      const serving = runCli(
        [
          "host",
          "publish",
          ...ws,
          "--state-dir",
          stateDir,
          "--peer-id",
          peer.deviceId,
          "--peer-pubkey",
          peer.publicKey,
          ...grants,
        ],
        { signal: controller.signal, stdout: resolve, stderr: () => {} },
      );
      serving.catch(reject);
      stop = async () => {
        controller.abort();
        await serving;
      };
      await promise;
    }
    await publish();
    const second = await remote(
      "bot",
      "ask",
      ...scope,
      ...thread,
      "--message",
      "private-follow-up",
    );
    assert.equal(second.threadId, first.threadId);
    assert.match(JSON.stringify(requests[1]), /fixture-answer-1/);
    const context = JSON.parse(requests[1].messages.at(-1).content.split("\n\n")[0]);
    assert.equal(context.conversationRuns[0].id, localRun.runId);
    assert.equal(context.conversationRuns[0].summary, "written");
    assert.deepEqual(context.recentRuns, []);
    assert.ok(frames.some((e) => e.phase === "transport"));
    assert.doesNotMatch(JSON.stringify(frames), /private-follow-up|fixture-answer/);
    await assert.rejects(remote("bot", "list", "--workspace", "ws_other"), /forbidden/i);
    await assert.rejects(
      remote("bot", "ask", ...scope, "--search", "demo", "--message", "test"),
      /forbidden/i,
    );
    const run = [
      "bot",
      "run",
      "--project",
      project.id,
      ...scope,
      "--turn",
      second.id,
      "--prompt",
      "reviewed task",
    ];
    await assert.rejects(remote(...run, "--confirm"), /forbidden/i);
    assert.deepEqual(
      (await rpc.runs.list({ workspaceId })).map((run) => run.id),
      [localRun.runId],
    );
    assert.equal(requests.length, 2);
    await stop();
    await publish("--allow-run", "--allow-approval", "--allow-source");
    const sourced = await remote(
      "bot",
      "ask",
      ...scope,
      "--search",
      "botFixture",
      "--message",
      "find definition",
    );
    assert.equal(sourced.references[0].line, 1);
    const unrelated = JSON.parse(requests[2].messages.at(-1).content.split("\n\n")[0]);
    assert.deepEqual(unrelated.conversationRuns, []);
    assert.equal(unrelated.recentRuns[0].id, localRun.runId);
    await assert.rejects(remote(...run), /confirm/);
    const result = await remote(...run, "--confirm");
    assert.equal((await remote(...run, "--confirm")).runId, result.runId);
    assert.equal((await rpc.runs.list({ workspaceId })).length, 2);
    for (
      let i = 0;
      i < 100 &&
      !(await rpc.approvals.list({ workspaceId })).some((item) => item.runId === result.runId);
      i++
    )
      await delay(50);
    const approval = (await remote("approval", "list", ...ws)).find(
      (item) => item.runId === result.runId,
    );
    assert.equal(approval.status, "pending");
    await assert.rejects(
      remote(
        "approval",
        "respond",
        ...ws,
        "--approval",
        approval.id,
        "--digest",
        approval.digest,
        "--scope",
        "run",
        "--decision",
        "allow",
      ),
      /forbidden/i,
    );
    await remote(
      "approval",
      "respond",
      ...ws,
      "--approval",
      approval.id,
      "--digest",
      approval.digest,
      "--decision",
      "deny",
    );
    assert.equal(
      (await rpc.approvals.list({ workspaceId })).find((item) => item.id === approval.id).status,
      "denied",
    );
    assert.deepEqual(sessions, ["local task", "reviewed task"]);
    await stop();
    stop = undefined;

    // A Bot starts with no folder, independently of any open workbench.
    const other = await cli(
      stateDir,
      "bot",
      "create",
      "--name",
      "Reader",
      "--avatar",
      "R",
      "--instructions",
      "Second role",
    );
    assert.notEqual(other.workspaceId, workspaceId);
    assert.equal(other.memory, "");
    const reader = ["--bot", other.id];
    const target = { workspaceId: other.workspaceId, botId: other.id };
    const runBot = (op, ...args) => cli(stateDir, "bot", op, ...reader, ...args);
    const changed = await runBot("update", "--name", "Reader 2");
    assert.equal(changed.instructions, "Second role");
    assert.equal(changed.avatar, "R");
    assert.equal((await cli(stateDir, "bot", "list")).length, 2);
    const chat = await runBot("ask", "--message", "Just chat");
    assert.deepEqual(chat.projectIds, []);
    assert.doesNotMatch(
      JSON.stringify(requests.at(-1)),
      /Only selected guidance|Use short sentences|fixture-answer-1/,
    );
    await assert.rejects(
      runBot("ask", "--message", "Search nothing", "--search", "demo"),
      /BOT_FOLDER_REQUIRED/,
    );
    await assert.rejects(runBot("bind", "--root", stateDir), /BOT_FOLDER_INVALID/);
    await assert.rejects(
      rpc.projects.register({
        workspaceId: other.workspaceId,
        rootPath: repo,
        kind: "git",
        name: "Bypass",
      }),
      /BOT_BIND_REQUIRED/,
    );
    const granted = await runBot("bind", "--root", repo, "--name", "demo");
    const readId = granted.folders[0].id;
    assert.notEqual(project.id, readId);
    assert.equal(granted.folders[0].access, "read");
    const plain = path.join(root, "plain");
    fs.mkdirSync(plain);
    fs.writeFileSync(path.join(plain, "demo.ts"), "botFixture fromPlain");
    fs.writeFileSync(path.join(plain, "credentials.ts"), "botFixture neverSent");
    fs.writeFileSync(path.join(plain, ".hidden.md"), "botFixture neverSent");
    fs.symlinkSync(path.join(repo, "private.ts"), path.join(plain, "link.ts"));
    fs.mkdirSync(path.join(plain, "inner"));
    const multi = await runBot("bind", "--root", plain, "--name", "demo");
    const plainId = multi.folders[1].id;
    await assert.rejects(runBot("bind", "--root", path.join(plain, "inner")), /BOT_FOLDER_OVERLAP/);
    await assert.rejects(runBot("bind", "--root", repo), /BOT_FOLDER_OVERLAP/);
    const both = await runBot(
      "ask",
      "--message",
      "Inspect both",
      "--search",
      "botFixture",
      "--thread",
      chat.threadId,
    );
    assert.deepEqual(both.references.map((r) => r.projectId).sort(), [readId, plainId].sort());
    assert.ok(both.references.every((r) => r.projectName === "demo" && r.path === "demo.ts"));
    assert.match(JSON.stringify(requests.at(-1)), /fromPlain/);
    assert.match(JSON.stringify(requests.at(-1)), /botFixture = 42/);
    assert.doesNotMatch(JSON.stringify(requests.at(-1)), /neverSent/);
    const one = await runBot(
      "ask",
      "--message",
      "Inspect one",
      "--search",
      "botFixture",
      "--thread",
      chat.threadId,
      "--project",
      plainId,
    );
    assert.deepEqual(
      one.references.map((r) => r.projectId),
      [plainId],
    );
    assert.doesNotMatch(JSON.stringify(requests.at(-1)), /Inspect both|botFixture = 42/);
    await assert.rejects(
      runBot("ask", "--message", "Cross scope", "--project", project.id),
      /PROJECT_NOT_FOUND/,
    );
    await assert.rejects(
      runBot("run", "--turn", one.id, "--project", plainId, "--prompt", "Read only", "--confirm"),
      /BOT_FOLDER_READ_ONLY/,
    );
    await assert.rejects(
      runBot(
        "run",
        "--turn",
        one.id,
        "--project",
        readId,
        "--project",
        plainId,
        "--prompt",
        "Ambiguous",
        "--confirm",
      ),
      /exactly one/,
    );
    const execute = (body) =>
      rpc.commands.execute({
        v: 1,
        commandId: randomUUID(),
        nonce: randomUUID(),
        clientKind: "local",
        deviceId: "test",
        workspaceId: other.workspaceId,
        issuedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 60000).toISOString(),
        body,
      });
    const task = { type: "task.create", projectId: plainId, prompt: "test" };
    assert.equal((await execute(task)).code, "UNAUTHORIZED_SCOPE");
    await runBot("access", "--project", plainId, "--access", "write");
    assert.equal(
      (await execute({ type: "pty.open", projectId: plainId, owner: "human", cols: 80, rows: 24 }))
        .code,
      "UNAUTHORIZED_SCOPE",
    );
    const handoff = {
      ...target,
      turnId: one.id,
      projectId: plainId,
      prompt: "do not upload",
      confirm: true,
    };
    await runBot("update", "--environment", "remote");
    await assert.rejects(rpc.bots.execute(handoff), /BOT_REMOTE_CONFIRMATION_REQUIRED/);
    await assert.rejects(
      rpc.bots.execute({ ...handoff, environment: "local" }),
      /BOT_REQUEST_CONFLICT/,
    );
    await runBot("update", "--environment", "local");
    await assert.rejects(
      rpc.bots.execute({ ...handoff, modelProfile: "other" }),
      /BOT_REQUEST_CONFLICT/,
    );
    const created = await execute(task);
    assert.equal(created.ok, true);
    await runBot("unbind", "--project", plainId);
    assert.equal(
      (await execute({ type: "run.start", taskId: created.data.taskId })).code,
      "UNAUTHORIZED_SCOPE",
    );
    const again = await runBot("bind", "--root", plain, "--access", "write");
    assert.notEqual(again.folders[1].id, plainId);
    assert.equal((await execute(task)).code, "UNAUTHORIZED_SCOPE");
    assert.equal((await rpc.bots.history({ ...target, threadId: chat.threadId })).length, 3);
    assert.equal((await rpc.runs.list(target)).length, 0);
    fs.renameSync(plain, plain + "-old");
    fs.symlinkSync(repo, plain);
    await assert.rejects(
      runBot("ask", "--message", "Do not follow", "--search", "demo"),
      /BOT_FOLDER_INVALID/,
    );
    assert.equal(
      (await execute({ ...task, projectId: again.folders[1].id })).code,
      "UNAUTHORIZED_SCOPE",
    );
  },
);

test("bot plans use a private workspace, local CLI, durable notifications and no model", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kp-"));
  const stateDir = path.join(root, "state"),
    repo = path.join(root, "repo");
  fs.mkdirSync(repo);
  let daemon = await startDaemon({ stateDir });
  t.after(async () => {
    await daemon.stop();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const client = () => createLocalUdsClient(readDaemonDiscovery(stateDir));
  fs.writeFileSync(
    path.join(stateDir, "auth.json"),
    JSON.stringify({
      apiUrl: "http://localhost.invalid",
      accessToken: randomUUID(),
      user: { id: "test" },
      verifiedAt: Date.now(),
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    }),
    { mode: 0o600 },
  );
  let rpc = client();
  await rpc.providers.save({
    profiles: [
      {
        name: "test",
        provider: "openai-compatible",
        modelId: "test",
        secretKeyName: "missing",
        baseUrl: "http://localhost.invalid/v1",
      },
    ],
  });
  const bot = await rpc.bots.create({ name: "Bot", modelProfile: "test" });
  const { workspaceId } = bot;
  const scope = { workspaceId, botId: bot.id };
  const bound = await rpc.bots.bindFolder({ ...scope, rootPath: repo, access: "read" });
  const projectId = bound.folders[0].id;
  const createdAt = new Date().toISOString();
  const dates = { createdAt, updatedAt: createdAt, version: 1 };
  const threadId = randomUUID();
  daemon.storage.bots.append({
    ...scope,
    id: randomUUID(),
    threadId,
    requestId: randomUUID(),
    question: "Demo",
    answer: "Hello",
    references: [],
    runId: null,
    createdAt,
  });
  daemon.storage.insertTask({ id: "task", workspaceId, projectId, prompt: "fixture", ...dates });
  daemon.storage.insertRun({
    id: "run",
    workspaceId,
    projectId,
    taskId: "task",
    executionId: "exec",
    status: "failed",
    executorMode: "api",
    parentRunId: null,
    forkFromCheckpointId: null,
    ...dates,
  });
  async function cli(action, ...args) {
    let result;
    await runCli(
      ["bot", "plans", action, "--bot", bot.id, ...args, "--state-dir", stateDir, "--json"],
      {
        stdout: (s) => {
          result = JSON.parse(s);
        },
        stderr: () => {},
        signal: AbortSignal.timeout(6000),
      },
    );
    return result;
  }
  const plan = await cli(
    "create",
    "--project",
    projectId,
    "--thread",
    threadId,
    "--weekdays",
    "09:00",
    "--timezone",
    "Asia/Shanghai",
    "--notify",
    "on",
  );
  assert.equal(plan.schedule.weekdaysOnly, true);
  assert.equal(plan.workspaceId, workspaceId);
  const id = ["--plan", plan.id];
  const requestId = randomUUID();
  const receipt = await cli("run", ...id, "--request-id", requestId);
  assert.equal(receipt.status, "reported");
  assert.equal((await rpc.botPlans.notifications(scope)).length, 1);
  await daemon.stop();
  daemon = await startDaemon({ stateDir });
  rpc = client();
  assert.equal((await cli("run", ...id, "--request-id", requestId)).id, receipt.id);
  assert.equal((await rpc.botPlans.notifications(scope)).length, 0);
  assert.equal((await rpc.botPlans.reports({ ...scope, threadId })).length, 1);
  assert.ok((await cli("read", "--receipt", receipt.id)).readAt);
  assert.equal((await cli("run", ...id)).reason, "no_change");
  assert.equal((await cli("edit", ...id, "--interval", "600")).schedule.intervalSeconds, 600);
  assert.equal((await cli("pause", ...id)).paused, "manual");
  assert.equal((await cli("resume", ...id)).paused, null);
  await rpc.bots.unbind({ ...scope, projectId });
  assert.equal((await rpc.botPlans.list(scope))[0].paused, "folder_missing");
  assert.equal(daemon.storage.listRuns(workspaceId).length, 1);
  assert.equal(await cli("delete", ...id, "--confirm"), true);
  assert.deepEqual(await rpc.botPlans.list(scope), []);
});
