import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { createCloudApiApp } from "../../apps/api/.cache/test-dist/app.js";
import { StatelessRelayHub } from "../../apps/api/.cache/test-dist/relay/hub.js";
import { userStateDir } from "../../apps/cli/dist/commands/auth.js";
function profile(base, id) {
  const dir = userStateDir(base, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(base, "active-user.json"), JSON.stringify(path.basename(dir)));
  return dir;
}
import { runCli } from "../../apps/cli/dist/cli-runner.js";
import { createLocalUdsClient, readDaemonDiscovery } from "../../apps/cli/dist/uds-client.js";
import { startDaemon } from "../../packages/daemon/dist/index.js";

test(
  "project Bot: persistent chat, encrypted CLI relay, scoped handoff and approval",
  { timeout: 35000 },
  async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "kb-"));
    const stateDir = profile(path.join(root, "host"), "user"),
      peerDir = profile(path.join(root, "peer"), "user"),
      repo = path.join(root, "repo");
    fs.mkdirSync(repo);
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
    let sawEventContext = false;
    const app = createCloudApiApp({
      relayHub: new StatelessRelayHub({ onForwarded: (env) => frames.push(env) }),
    });
    const server = http.createServer(async (req, res) => {
      if (req.url === "/v1/chat/completions") {
        const parts = [];
        for await (const piece of req) parts.push(piece);
        const body = JSON.parse(Buffer.concat(parts));
        // Only the model endpoint is simulated. Pi chooses the tool path and Core handles its approval.
        const task = Boolean(body.tools?.some((tool) => tool.function?.name === "bash"));
        const invoke = task && !body.messages.some((message) => message.role === "tool");
        if (!task) requests.push(body);
        if (invoke) {
          if (JSON.stringify(body.messages).includes("git_commit")) sawEventContext = true;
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
          ? sessions.at(-1) === "local task"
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
      await runCli([...args, "--state-dir", path.resolve(dir, "../.."), "--json"], {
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
    const authorize = (userId, action = "open") =>
      new Promise((resolve, reject) => {
        const { socketPath, token } = readDaemonDiscovery(stateDir);
        const req = http.request(
          {
            socketPath,
            path: "/v1/bot-browser/authorize",
            method: "POST",
            headers: { authorization: "Bearer " + token },
          },
          (res) => {
            res.resume();
            resolve(res.statusCode);
          },
        );
        req.on("error", reject);
        req.end(JSON.stringify({ userId, botId: bot.id, action }));
      });
    assert.equal(await authorize("user"), 403);
    await rpc.botPlans.session({
      source: "desktop",
      expiresAt: new Date(Date.now() + 60000).toISOString(),
    });
    assert.equal(await authorize("user"), 200);
    assert.equal(await authorize("other"), 403);
    assert.equal(await authorize("user", "unsupported"), 403);
    await rpc.botPlans.session({ source: "desktop", expiresAt: null });
    assert.equal(await authorize("user"), 403);
    const sibling = userStateDir(path.resolve(stateDir, "../.."), "other");
    fs.mkdirSync(sibling, { recursive: true });
    await assert.rejects(
      rpc.bots.bindFolder({ workspaceId, botId: bot.id, rootPath: sibling, access: "read" }),
      /BOT_FOLDER_INVALID/,
    );
    await assert.rejects(rpc.backup.create({ outputDir: sibling }), /Protected account/);
    const alias = path.join(root, "alias");
    fs.symlinkSync(sibling, alias);
    await assert.rejects(
      rpc.diagnostics.export({ outputPath: path.join(alias, "diagnostic.json") }),
      /Protected account/,
    );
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
    const skills = (...args) => cli(stateDir, "bot", "skills", ...args, ...scope);
    assert.ok((await skills("list")).available.some((s) => s.name === "demo-guide"));
    assert.deepEqual((await skills("disable", "--name", "demo-guide")).selected, []);
    await assert.rejects(
      rpc.bots.update({
        workspaceId,
        botId: bot.id,
        skills: ["demo-guide"],
        expectedSkills: ["demo-guide"],
      }),
      /BOT_SKILLS_STALE/,
    );
    assert.deepEqual((await skills("enable", "--name", "demo-guide")).selected, ["demo-guide"]);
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
    const quick = await rpc.botLibrary.quickAccess({});
    assert.equal(quick.chats[0].botId, bot.id);
    assert.deepEqual(quick.chats[0].folders, [project.name]);
    assert.deepEqual(quick.runs, [
      {
        workspaceId,
        botId: bot.id,
        botName: bot.name,
        projectId: project.id,
        projectName: project.name,
        runId: localRun.runId,
        status: "awaiting_approval",
        expiresAt: pending.expiresAt,
      },
    ]);
    assert.doesNotMatch(
      JSON.stringify(quick),
      /printf reviewed|fixture-answer|local task|Use short sentences/,
    );
    assert.equal(JSON.stringify(quick).includes(repo), false);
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
    const lessons = (op, ...args) => cli(stateDir, "bot", "lessons", op, ...scope, ...args);
    assert.equal((await lessons("list", "--project", project.id)).runId, completed.id);
    const lessonSource = ["--run", completed.id];
    const lessonDraft = await lessons("preview", ...lessonSource);
    assert.equal(lessonDraft.text, "written");
    const review = [
      ...lessonSource,
      "--digest",
      lessonDraft.digest,
      "--text",
      "Review the generated fixture before merging",
    ];
    await assert.rejects(lessons("save", ...review), /confirm/);
    const runNotes = () => cli(stateDir, "bot", "memory", "list", ...scope, "--source", "run");
    assert.equal((await runNotes()).memories.length, 0);
    const note = await lessons("save", ...review, "--confirm");
    assert.equal(note.sourceRunId, completed.id);
    assert.equal(note.projectId, project.id);
    assert.equal(requests.length, 1);
    assert.deepEqual((await rpc.botLibrary.quickAccess({})).runs, []);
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
    assert.deepEqual((await runNotes()).memories, [note]);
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
          path.resolve(stateDir, "../.."),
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
    assert.match(JSON.stringify(requests[1]), /Review the generated fixture before merging/);
    await cli(stateDir, "bot", "memory", "delete", ...scope, "--id", note.id);
    assert.equal((await runNotes()).memories.length, 0);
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
    await assert.rejects(
      remote("bot", "ask", ...scope, "--smart-search", "--message", "check demo"),
      /forbidden/i,
    );
    await assert.rejects(
      remote("bot", "ask", ...scope, "--model", "demo", "--message", "test"),
      /host/i,
    );
    await assert.rejects(remote("bot", "review", ...scope), /host/i);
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
    const runRequests = async () =>
      (await rpc.botStudio.usage({ workspaceId, botId: bot.id })).rows
        .filter((r) => r.kind === "run")
        .reduce((total, r) => total + r.requests, 0);
    const initialRequests = await runRequests();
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
    const brief = await remote("bot", "brief", ...scope);
    assert.ok(brief.changes.some((r) => r.runId === result.runId));
    assert.doesNotMatch(JSON.stringify(brief), /prompt|rootPath|summary|worktreePath/);
    await assert.rejects(
      remote("bot", "brief", "--bot", bot.id, "--workspace", "ws_other"),
      /forbidden/i,
    );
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
    const deniedRun = async () =>
      (await rpc.runs.list({ workspaceId })).find((r) => r.id === result.runId);
    for (let i = 0; i < 100 && (await deniedRun()).status !== "failed"; i++) await delay(30);
    assert.equal((await deniedRun()).status, "failed");
    assert.equal((await deniedRun()).summary, "Action denied by human approval");
    const deskSnapshot = await rpc.botWorkbench.snapshot({});
    assert.equal(deskSnapshot.events.find((e) => e.id === result.runId).state, "denied");
    assert.equal(await runRequests(), initialRequests + 1);
    assert.deepEqual(sessions, ["local task", "reviewed task"]);
    await stop();
    stop = undefined;

    // A separate, approved task can suggest a draft. Analysis does not run the model or authorize future work.
    const repeatTurn = await cli(
      stateDir,
      "bot",
      "ask",
      ...scope,
      "--message",
      "Check the fixture again",
    );
    const repeatRun = await cli(
      stateDir,
      "bot",
      "run",
      ...scope,
      "--turn",
      repeatTurn.id,
      "--project",
      project.id,
      "--prompt",
      "local task",
      "--confirm",
    );
    let repeatApproval;
    for (let i = 0; i < 100 && !repeatApproval; i++) {
      await delay(40);
      repeatApproval = (await rpc.approvals.list({ workspaceId })).find(
        (a) => a.runId === repeatRun.runId,
      );
    }
    assert.equal(repeatApproval.status, "pending");
    await cli(
      stateDir,
      "approval",
      "respond",
      ...ws,
      "--approval",
      repeatApproval.id,
      "--digest",
      repeatApproval.digest,
      "--decision",
      "allow",
    );
    const reviewRuns = () => cli(stateDir, "bot", "review", ...scope, "--project", project.id);
    for (let i = 0; i < 100 && !(await reviewRuns()).repeats.length; i++) await delay(40);
    const count = requests.length;
    const report = await reviewRuns();
    assert.equal(report.total, 3);
    assert.equal(report.issues[0].reason, "denied");
    assert.equal(report.repeats[0].automation, "ready");
    assert.doesNotMatch(JSON.stringify(report), /local task|written|reviewed task/);
    const fromRun = [
      "bot",
      "automations",
      "create",
      ...scope,
      "--project",
      project.id,
      "--from-run",
      repeatRun.runId,
      "--name",
      "Fixture",
      "--daily",
      "09:00",
      "--timezone",
      "UTC",
      "--max-runs",
      "2",
      "--failure-limit",
      "1",
    ];
    await assert.rejects(cli(stateDir, ...fromRun, "--prompt", "change"), /without --prompt/);
    const suggestion = await cli(stateDir, ...fromRun);
    assert.equal(suggestion.threadId, repeatTurn.threadId);
    assert.equal(suggestion.status, "draft");
    assert.equal("prompt" in suggestion, false);
    assert.equal((await reviewRuns()).repeats[0].automation, "existing");
    await assert.rejects(cli(stateDir, ...fromRun), /BOT_REPEAT_STALE/);
    assert.equal(requests.length, count);
    assert.equal(sessions.length, 3);

    const usage = await cli(stateDir, "bot", "usage", ...scope);
    assert(usage.rows.some((row) => row.kind === "run" && row.input > 0));
    assert(usage.rows.some((row) => row.kind === "chat" && row.output > 0));
    const attached = {
      botId: bot.id,
      workspaceId,
      projectIds: [],
      question: "Describe the document",
      requestId: randomUUID(),
      attachments: [{ kind: "document", name: "example.txt", text: "onlyInTransit" }],
    };
    const sent = await rpc.bots.ask(attached);
    assert.match(JSON.stringify(requests.at(-1)), /onlyInTransit/);
    assert(sent.attachmentDigest);
    assert.doesNotMatch(JSON.stringify(sent), /example.txt|onlyInTransit/);
    assert.equal((await rpc.bots.ask(attached)).id, sent.id);
    await assert.rejects(
      rpc.bots.ask({ ...attached, attachments: [{ ...attached.attachments[0], text: "changed" }] }),
    );
    const summary = await rpc.botStudio.summary({
      workspaceId,
      botId: bot.id,
      threadId: sent.threadId,
      projectIds: [],
    });
    assert.equal(summary.notes[0].turnId, sent.id);
    assert.doesNotMatch(JSON.stringify(summary), /onlyInTransit/);

    const usageLimit = (tokens) =>
      cli(stateDir, "bot", "usage", "configure", ...scope, "--tokens", tokens, "--confirm");
    const beforeLimit = requests.length;
    await usageLimit("1");
    await assert.rejects(
      cli(stateDir, "bot", "ask", ...scope, "--message", "Over budget", "--no-projects"),
      /BOT_BUDGET/,
    );
    assert.equal(requests.length, beforeLimit);
    await usageLimit("off");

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
    const knowledge = (action, ...args) =>
      cli(stateDir, "bot", "knowledge", action, ...reader, ...args);
    const buildIndex = (id) => knowledge("build", "--project", id, "--confirm");
    await assert.rejects(knowledge("build", "--project", readId), /confirm/);
    await assert.rejects(buildIndex(project.id));
    assert.equal((await buildIndex(readId)).files, 1);
    assert.equal((await buildIndex(plainId)).files, 1);
    assert.equal((await rpc.botKnowledge.list(target)).length, 2);
    const matches = await knowledge("search", "--query", "botFixture");
    assert.deepEqual(matches.hits.map((h) => h.projectId).sort(), [readId, plainId].sort());
    assert.doesNotMatch(JSON.stringify(matches), /neverSent/);
    assert.deepEqual(
      (await knowledge("search", "--project", plainId, "--query", "fromPlain")).hits.map(
        (h) => h.projectId,
      ),
      [plainId],
    );
    await assert.rejects(
      rpc.botKnowledge.search({ ...target, projectIds: [project.id], query: "botFixture" }),
    );
    const smart = await runBot(
      "ask",
      "--message",
      "Where is botFixture defined?",
      "--smart-search",
    );
    assert.equal(smart.smartSearch, true);
    assert.deepEqual(smart.references.map((r) => r.projectId).sort(), [readId, plainId].sort());
    const source = (id) =>
      rpc.bots.source({
        ...target,
        turnId: smart.id,
        index: smart.references.findIndex((r) => r.projectId === id),
      });
    assert.match((await source(readId)).lines[0], /botFixture = 42/);
    assert.match((await source(plainId)).lines[0], /fromPlain/);
    fs.writeFileSync(path.join(plain, "demo.ts"), "changed");
    await assert.rejects(source(plainId), /BOT_SOURCE_CHANGED/);
    const stale = await knowledge("search", "--query", "fromPlain");
    assert.deepEqual(stale.staleProjectIds, [plainId]);
    assert.deepEqual(stale.hits, []);
    await assert.rejects(knowledge("watch", "--project", plainId), /confirm/);
    const watching = await knowledge("watch", "--project", plainId, "--confirm");
    const dueAt = Date.parse(watching.nextCheckAt);
    assert.ok(Number.isFinite(dueAt));
    const indexState = async () =>
      (await rpc.botKnowledge.list(target)).find((item) => item.projectId === plainId);
    await daemon.scheduler.tickOnce(dueAt);
    for (let i = 0; i < 100 && (await indexState()).revision === watching.revision; i++)
      await delay(20);
    assert.equal((await knowledge("search", "--query", "changed")).hits[0]?.projectId, plainId);
    assert.equal((await knowledge("unwatch", "--project", plainId, "--confirm")).nextCheckAt, null);
    fs.writeFileSync(path.join(plain, "demo.ts"), "botFixture fromPlain");
    await buildIndex(plainId);
    assert.equal((await indexState()).nextCheckAt, null);
    await assert.rejects(
      rpc.bots.source({ ...target, turnId: first.id, index: 0 }),
      /BOT_SOURCE_CHANGED/,
    );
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
    const auto = (action, ...args) =>
      cli(stateDir, "bot", "automations", action, ...reader, ...args);
    const draft = await auto(
      "create",
      "--thread",
      chat.threadId,
      "--project",
      plainId,
      "--name",
      "Check build",
      "--prompt",
      "Check build",
      "--describe",
      "every 30 minutes",
      "--max-runs",
      "3",
      "--failure-limit",
      "1",
    );
    assert.equal(draft.status, "draft");
    const enable = (digest) => auto("enable", "--id", draft.id, "--digest", digest, "--confirm");
    await assert.rejects(enable("0".repeat(64)), /latest version/);
    assert.equal((await enable(draft.digest)).status, "enabled");
    await assert.rejects(enable(draft.digest), /latest version/);
    assert.equal(await auto("history", "--id", draft.id), null);
    const snapshot = await rpc.backup.create({ outputDir: path.join(root, "safe-copy") });
    const copy = new DatabaseSync(snapshot.backupPath, { readOnly: true });
    try {
      assert.equal(
        copy.prepare("SELECT status FROM bot_automations WHERE id=?").get(draft.id).status,
        "paused",
      );
      for (const table of ["bot_knowledge", "bot_knowledge_chunks", "bot_knowledge_fts"])
        assert.equal(copy.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n, 0);
    } finally {
      copy.close();
    }
    assert.equal((await auto("get", "--id", draft.id)).status, "enabled");
    assert.equal((await auto("pause", "--id", draft.id)).status, "paused");
    const created = await execute(task);
    assert.equal(created.ok, true);
    await runBot("unbind", "--project", plainId);
    assert.deepEqual(
      (await rpc.botKnowledge.list(target)).map((i) => i.projectId),
      [readId],
    );
    await assert.rejects(knowledge("search", "--project", plainId, "--query", "fromPlain"));
    await knowledge("clear", "--project", readId, "--confirm");
    assert.deepEqual((await knowledge("search", "--query", "botFixture")).hits, []);
    await buildIndex(readId);
    assert.equal((await knowledge("search", "--query", "botFixture")).hits.length, 1);
    assert.equal(
      (await execute({ type: "run.start", taskId: created.data.taskId })).code,
      "UNAUTHORIZED_SCOPE",
    );
    const again = await runBot("bind", "--root", plain, "--access", "write");
    assert.notEqual(again.folders[1].id, plainId);
    assert.equal((await execute(task)).code, "UNAUTHORIZED_SCOPE");
    assert.equal((await rpc.bots.history({ ...target, threadId: chat.threadId })).length, 3);
    assert.equal((await rpc.runs.list(target)).length, 0);
    // Exercise a real scheduler tick through Core, Pi and Runner. Enabling a schedule
    // cannot grant approval for a tool, even if two ticks see the same occurrence.
    await runBot("access", "--project", readId, "--access", "write");
    const scheduled = await auto(
      "create",
      "--thread",
      chat.threadId,
      "--project",
      readId,
      "--name",
      "Build",
      "--prompt",
      "reviewed task",
      "--on",
      "git_commit",
      "--max-runs",
      "3",
      "--failure-limit",
      "3",
    );
    const enabled = await auto(
      "enable",
      "--id",
      scheduled.id,
      "--digest",
      scheduled.digest,
      "--confirm",
    );
    assert.equal(scheduled.schedule.event, "git_commit");
    git("commit", "--allow-empty", "-m", "local event");
    for (let i = 0; i < 2; i++) await daemon.scheduler.tickOnce(Date.parse(enabled.nextAt));
    const receipts = () => rpc.botAutomations.history({ ...target, id: scheduled.id });
    for (let i = 0; i < 100 && (await receipts())[0]?.status !== "awaiting_approval"; i++)
      await delay(50);
    const records = await receipts();
    assert.equal(records.length, 1);
    assert.equal(records[0].status, "awaiting_approval");
    assert.deepEqual(records[0].trigger, {
      event: "git_commit",
      head: git("rev-parse", "HEAD").toString().trim(),
    });
    assert.equal(sawEventContext, true);
    const request = (await rpc.approvals.list({ workspaceId: target.workspaceId })).find(
      (a) => a.runId === records[0].runId,
    );
    assert.equal(request.status, "pending");
    await cli(
      stateDir,
      "approval",
      "respond",
      "--workspace",
      target.workspaceId,
      "--approval",
      request.id,
      "--digest",
      request.digest,
      "--decision",
      "deny",
    );
    for (let i = 0; i < 100 && !(await receipts())[0]?.completedAt; i++) await delay(50);
    assert.equal((await receipts())[0].reason, "rejected");
    assert.equal(
      daemon.storage.bots.find(other, "run_id", records[0].runId).initiatedBy,
      "automation",
    );
    assert.equal((await auto("get", "--id", scheduled.id)).status, "paused");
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
  const stateDir = profile(path.join(root, "state"), "test"),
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
  daemon.storage.tasks.insert({ id: "task", workspaceId, projectId, prompt: "fixture", ...dates });
  daemon.storage.runs.insert({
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
      [
        "bot",
        "plans",
        action,
        "--bot",
        bot.id,
        ...args,
        "--state-dir",
        path.resolve(stateDir, "../.."),
        "--json",
      ],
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
  const described = ["--describe", "工作日下午三点半检查项目", "--timezone", "Asia/Shanghai"];
  const preview = await cli("preview", ...described);
  assert.deepEqual(preview.schedule, {
    kind: "daily",
    weekdaysOnly: true,
    time: "15:30",
    timeZone: "Asia/Shanghai",
  });
  assert.ok(Date.parse(preview.nextAt) > Date.now());
  await assert.rejects(cli("preview", ...described, "--daily", "09:00"), /explicit schedule/);
  await assert.rejects(cli("preview", "--describe", "每隔两小时自动执行任务"), /Unsupported/);
  await assert.rejects(
    cli("create", ...described, "--project", projectId, "--thread", threadId),
    /--confirm/,
  );
  assert.equal((await rpc.botPlans.list(scope)).length, 0);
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
  const edited = await cli("edit", ...id, "--describe", "every 2 hours", "--confirm");
  assert.deepEqual(edited.schedule, {
    kind: "interval",
    intervalSeconds: 7200,
    timeZone: "Asia/Shanghai",
  });
  assert.equal((await cli("edit", ...id, "--interval", "600")).schedule.intervalSeconds, 600);
  assert.equal((await cli("pause", ...id)).paused, "manual");
  assert.equal((await cli("resume", ...id)).paused, null);
  await rpc.bots.unbind({ ...scope, projectId });
  assert.equal((await rpc.botPlans.list(scope))[0].paused, "folder_missing");
  assert.equal(daemon.storage.runs.list(workspaceId).length, 1);
  assert.equal(await cli("delete", ...id, "--confirm"), true);
  assert.deepEqual(await rpc.botPlans.list(scope), []);
});

test("bot jobs require a manifest digest, isolate reviewers and gate final acceptance", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kj-"));
  const stateDir = profile(root, "reviewer");
  const messages = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    messages.push(body);
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const part of [
      {
        delta: {
          role: "assistant",
          content: messages.length === 1 ? "Reviewed." : '[{"prompt":"Plan draft","after":[]}]',
        },
        finish_reason: null,
      },
      { delta: {}, finish_reason: "stop" },
    ]) {
      res.write(
        "data: " +
          JSON.stringify({
            id: "review",
            object: "chat.completion.chunk",
            created: 1,
            model: "demo",
            choices: [{ index: 0, ...part }],
          }) +
          "\n\n",
      );
    }
    res.end("data: [DONE]\n\n");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  let daemon;
  t.after(async () => {
    await daemon?.stop();
    server.closeAllConnections();
    server.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  daemon = await startDaemon({ stateDir });
  fs.writeFileSync(
    path.join(stateDir, "auth.json"),
    JSON.stringify({
      user: { id: "reviewer" },
      apiUrl: "http://localhost.invalid",
      verifiedAt: Date.now(),
      accessToken: randomUUID(),
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    }),
    { mode: 0o600 },
  );
  const rpc = createLocalUdsClient(readDaemonDiscovery(stateDir));
  const baseUrl = "http://127.0.0.1:" + server.address().port + "/v1";
  await rpc.providers.save({
    profiles: [
      {
        name: "demo",
        provider: "openai-compatible",
        modelId: "demo",
        secretKeyName: "review.key",
        baseUrl,
      },
    ],
  });
  fs.writeFileSync(
    path.join(stateDir, "secrets.vault.json"),
    JSON.stringify({ "review.key": "example" }),
    { mode: 0o600 },
  );
  const owner = await rpc.bots.create({
    name: "Owner",
    instructions: "private owner instructions",
    modelProfile: "demo",
  });
  const reviewer = await rpc.bots.create({ name: "Reviewer", modelProfile: "demo" });
  const file = path.join(root, "job.json");
  fs.writeFileSync(
    file,
    JSON.stringify({
      title: "Private goal",
      doneWhen: "private acceptance criteria",
      steps: [
        {
          id: "review",
          kind: "review",
          botId: reviewer.id,
          prompt: "Review this isolated note.",
          dependsOn: [],
        },
      ],
    }),
  );
  async function cli(action, ...args) {
    let out;
    await runCli(
      ["bot", "jobs", action, "--bot", owner.id, ...args, "--state-dir", root, "--json"],
      {
        stdout: (s) => {
          out = JSON.parse(s);
        },
        stderr: () => {},
        signal: AbortSignal.timeout(8000),
      },
    );
    return out;
  }
  const draft = await cli("create", "--file", file);
  assert.equal(draft.status, "draft");
  const job = ["--job", draft.id];
  const view = () => cli("show", ...job);
  const initial = await view();
  await assert.rejects(() => cli("start", ...job, "--confirm", "wrong-digest"));
  assert.equal(messages.length, 0);
  await cli("start", ...job, "--confirm", initial.digest);
  let blocked;
  for (let i = 0; i < 100; i++) {
    blocked = await view();
    if (blocked.status === "blocked") break;
    await delay(40);
  }
  assert.equal(blocked.steps[0].status, "review_ready");
  assert.equal(messages.length, 1);
  assert.match(JSON.stringify(messages[0]), /Review this isolated note/);
  assert.doesNotMatch(
    JSON.stringify(messages[0]),
    /private owner instructions|private acceptance criteria|Private goal/,
  );
  assert.equal(messages[0].tools?.length ?? 0, 0);
  assert.equal((await cli("evidence", ...job, "--step", "review")).answer, "Reviewed.");
  const verifying = await cli(
    "accept",
    ...job,
    "--step",
    "review",
    "--confirm",
    blocked.digest,
    "--note",
    "Checked the review.",
  );
  assert.equal(verifying.status, "verifying");
  assert.equal(
    (await cli("complete", ...job, "--confirm", (await view()).digest, "--note", "No issues left."))
      .status,
    "completed",
  );
  assert.equal(daemon.storage.goals.get(draft.id).state, "completed");
  assert.equal(daemon.storage.runs.list(reviewer.workspaceId).length, 0);
  assert.equal(daemon.storage.bots.listTurns(owner.workspaceId).length, 0);
  const args = ["--model", "demo", "--title", "Draft plan", "--done-when", "One step"];
  await assert.rejects(() => cli("suggest", ...args));
  assert.equal(messages.length, 1);
  const suggestion = await cli("suggest", ...args, "--confirm");
  assert.equal(suggestion.steps[0].kind, "review");
  assert.equal(suggestion.steps[0].botId, owner.id);
  assert.equal(messages.length, 2);
  assert.equal(daemon.storage.botJobs.list(owner.workspaceId, owner.id).length, 1);
  const scope = { workspaceId: owner.workspaceId, botId: owner.id };
  const threadId = (await rpc.bots.threads(scope))[0].threadId;
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "job-folder-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 3 }));
  const linked = await rpc.bots.bindFolder({ ...scope, rootPath: folder, access: "read" });
  const projectId = linked.folders[0].id;
  const planArgs = [
    ...args,
    "--project",
    projectId,
    "--thread",
    threadId,
    "--request-id",
    randomUUID(),
  ];
  await assert.rejects(cli("plan", ...planArgs), /confirm/);
  await assert.rejects(cli("plan", ...planArgs, "--confirm"));
  assert.equal(messages.length, 2);
  await rpc.bots.access({ ...scope, projectId, access: "write" });
  const planned = await cli("plan", ...planArgs, "--confirm");
  assert.equal(planned.status, "draft");
  assert.equal(planned.steps[0].kind, "run");
  assert.equal((await cli("plan", ...planArgs, "--confirm")).id, planned.id);
  await assert.rejects(cli("plan", ...planArgs, "--parallelism", "2", "--confirm"));
  assert.equal(messages.length, 3);
  assert.equal(JSON.stringify(messages[2]).includes(folder), false);
  assert.equal(messages[2].tools?.length ?? 0, 0);
  const board = await cli("board");
  assert.equal(board.lanes.find((l) => l.lane === "planned").jobs[0].id, planned.id);
  assert.equal(board.lanes.find((l) => l.lane === "finished").jobs[0].percent, 100);
  assert.doesNotMatch(JSON.stringify(board), /Plan draft|private acceptance criteria|review.key/);
  const plannedJob = ["--job", planned.id];
  const report = await cli("report", ...plannedJob);
  assert.equal(report.next, "start");
  assert.equal(report.steps[0].editable, true);
  const original = await cli("show", ...plannedJob);
  assert.equal(original.steps[0].projectId, projectId);
  const changes = path.join(root, "remaining.json");
  fs.writeFileSync(
    changes,
    JSON.stringify({
      steps: [
        { id: "rev", kind: "review", botId: owner.id, prompt: "Manually revised", dependsOn: [] },
      ],
    }),
  );
  const revision = [...plannedJob, "--file", changes, "--confirm", original.digest];
  const changed = await cli("revise", ...revision);
  assert.equal(changed.status, "draft");
  assert.equal(changed.steps[0].id, "rev");
  await assert.rejects(cli("revise", ...revision), /changed/);
  await assert.rejects(cli("start", ...plannedJob, "--confirm", original.digest), /changed/);
  const updates = await rpc.botJobs.updates({ ...scope, threadId });
  assert.equal(updates.length, 1);
  assert.equal(updates[0].id, planned.id);
  assert.doesNotMatch(JSON.stringify(updates), /Manually revised|review.key|One step/);
  await assert.rejects(rpc.botJobs.updates({ ...scope, botId: reviewer.id, threadId }));
  assert.equal(messages.length, 3);
  assert.equal(daemon.storage.runs.list(owner.workspaceId).length, 0);
});

test(
  "delegated jobs use target approval scope and block dependents after denial",
  { timeout: 15000 },
  async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "kjr-"));
    const stateDir = profile(path.join(root, "state"), "worker");
    const repo = path.join(root, "repo");
    fs.mkdirSync(repo);
    const git = (...args) =>
      execFileSync("git", ["-c", "user.name=Bot", "-c", "user.email=bot@example.org", ...args], {
        cwd: repo,
        stdio: "pipe",
      });
    git("init", "-b", "main");
    fs.writeFileSync(path.join(repo, "README"), "Fixture");
    git("add", "README");
    git("commit", "-m", "Fixture");
    let calls = 0;
    const daemon = await startDaemon({
      stateDir,
      runnerBinaryPath: path.resolve("target/debug/kipivod"),
      harness: {
        name: "job-test",
        async runSession(ctx) {
          calls++;
          const result = await ctx.executeTool({
            toolName: "bash",
            arguments: { cmd: "printf approval-test" },
          });
          assert.equal(result.ok, false);
          return { summary: "Approval declined" };
        },
      },
    });
    t.after(async () => {
      await daemon.stop();
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    });
    const rpc = createLocalUdsClient(readDaemonDiscovery(stateDir));
    await rpc.botPlans.session({
      source: "desktop",
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    });
    await rpc.providers.save({
      profiles: [
        {
          name: "demo",
          provider: "openai-compatible",
          modelId: "demo",
          secretKeyName: "worker.key",
          baseUrl: "http://localhost.invalid/v1",
        },
      ],
    });
    fs.writeFileSync(
      path.join(stateDir, "secrets.vault.json"),
      JSON.stringify({ "worker.key": "example" }),
      { mode: 0o600 },
    );
    const owner = await rpc.bots.create({ name: "Owner", modelProfile: "demo" });
    const target = await rpc.bots.create({ name: "Worker", modelProfile: "demo" });
    const scope = { botId: owner.id, workspaceId: owner.workspaceId };
    const worker = { botId: target.id, workspaceId: target.workspaceId };
    const bound = await rpc.bots.bindFolder({ ...worker, rootPath: repo, access: "write" });
    const projectId = bound.folders[0].id;
    const draft = await rpc.botJobs.create({
      ...scope,
      title: "Review",
      doneWhen: "Two runs",
      parallelism: 2,
      reviewAt: null,
      steps: [
        { id: "a", kind: "run", botId: target.id, projectId, prompt: "First", dependsOn: [] },
        { id: "b", kind: "run", botId: target.id, projectId, prompt: "Second", dependsOn: ["a"] },
      ],
    });
    const key = { ...scope, id: draft.id };
    await rpc.botJobs.act({
      ...key,
      version: draft.version,
      action: "start",
      confirmDigest: draft.digest,
    });
    let approval;
    for (let i = 0; i < 100; i++) {
      approval = (await rpc.approvals.list({ workspaceId: worker.workspaceId }))[0];
      if (approval) break;
      await delay(40);
    }
    assert.equal(approval?.status, "pending");
    assert.equal((await rpc.approvals.list({ workspaceId: scope.workspaceId })).length, 0);
    const respond = (workspaceId, scopeGrant, decision = "allow") =>
      rpc.commands.execute({
        v: 1,
        workspaceId,
        commandId: randomUUID(),
        nonce: randomUUID(),
        deviceId: "local",
        clientKind: "local",
        issuedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 60000).toISOString(),
        body: {
          type: "approval.respond",
          approvalId: approval.id,
          digest: approval.digest,
          decision,
          scopeGrant,
        },
      });
    assert.equal((await respond(scope.workspaceId, "once")).code, "UNAUTHORIZED_SCOPE");
    assert.equal((await respond(worker.workspaceId, "run")).code, "UNAUTHORIZED_SCOPE");
    assert.equal((await respond(worker.workspaceId, "once", "deny")).ok, true);
    let job;
    for (let i = 0; i < 100; i++) {
      job = await rpc.botJobs.get(key);
      if (job.status === "blocked") break;
      await delay(40);
    }
    assert.equal(job.status, "blocked");
    assert.equal(job.steps[0].reason, "rejected");
    assert.equal(job.steps[1].status, "queued");
    await assert.rejects(() =>
      rpc.botJobs.act({
        ...key,
        version: job.version,
        action: "retry",
        stepId: "a",
        confirmDigest: job.digest,
      }),
    );
    assert.equal(calls, 1);
    assert.equal(daemon.storage.runs.list(scope.workspaceId).length, 0);
    assert.equal(daemon.storage.runs.list(worker.workspaceId).length, 1);
    assert.equal(daemon.storage.bots.find(target, "run_id", approval.runId).initiatedBy, "job");
  },
);

test("switching accounts selects an independent daemon, Bot, workspace and credential store", async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "kipivo-profiles-"));
  const daemons = [];
  t.after(async () => {
    for (const daemon of daemons) await daemon.stop();
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 3 });
  });
  async function command(...args) {
    const output = [];
    await runCli([...args, "--state-dir", base, "--json"], {
      stdout: (line) => output.push(...line.split("\n").map((value) => JSON.parse(value))),
      stderr: () => {},
    });
    return output;
  }
  function select(id) {
    const dir = profile(base, id);
    fs.writeFileSync(
      path.join(dir, "auth.json"),
      JSON.stringify({
        user: { id, email: "shared@example.org" },
        verifiedAt: Date.now(),
        accessToken: randomUUID(),
        expiresAt: new Date(Date.now() + 60000).toISOString(),
      }),
    );
    return dir;
  }
  for (const id of ["alpha", "beta"]) {
    const dir = select(id);
    daemons.push(await startDaemon({ stateDir: dir }));
    const bots = await command("bot", "list");
    assert.deepEqual(bots, []);
    assert.deepEqual((await command("secrets", "list"))[0].keys, []);
    await command("secrets", "set", "--key", id, "--value", "fixture");
    const [bot] = await command("bot", "create", "--name", id);
    await command(
      "bot",
      "memory",
      "save",
      "--bot",
      bot.id,
      "--global",
      "--key",
      "owner",
      "--text",
      id + " preferences",
    );
    if (id === "alpha") {
      const sample = fs.mkdtempSync(path.join(os.tmpdir(), "kipivo-personal-"));
      t.after(() => fs.rmSync(sample, { force: true, recursive: true, maxRetries: 3 }));
      fs.writeFileSync(path.join(sample, "sample.ts"), "const 独立测试 = 123;");
      const [attached] = await command("bot", "bind", "--bot", bot.id, "--root", sample);
      await command(
        "bot",
        "knowledge",
        "build",
        "--bot",
        bot.id,
        "--project",
        attached.folders[0].id,
        "--confirm",
      );
    }
    await command("workspaces", "create", "--name", id);
  }
  for (const id of ["alpha", "beta"]) {
    const profileDir = select(id);
    const rpc = createLocalUdsClient(readDaemonDiscovery(profileDir));
    assert.deepEqual(
      (await rpc.botLibrary.quickAccess({})).chats.map((b) => b.botName),
      [id],
    );
    const bots = await command("bot", "list");
    assert.equal(bots[0].name, id);
    const notes = await command("bot", "memory", "preview", "--bot", bots[0].id);
    assert.deepEqual(
      notes.map((m) => m.text),
      [id + " preferences"],
    );
    const [result] = await command(
      "bot",
      "knowledge",
      "search",
      "--bot",
      bots[0].id,
      "--query",
      "独立",
    );
    assert.equal(result.hits.length, id === "alpha" ? 1 : 0);
    assert.equal(bots.length, 1);
    assert.deepEqual((await command("secrets", "list"))[0].keys, [id]);
    const workspaces = await command("workspaces");
    assert.equal(workspaces.length, 1);
    assert.equal(workspaces[0].name, id);
  }
});

async function chatFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kb-retry-"));
  const stateDir = profile(root, "test");
  const models = [];
  const responses = [];
  const comparisonInputs = [];
  const disconnected = [];
  const history = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const { model, messages } = JSON.parse(Buffer.concat(chunks));
    if (
      messages.some(
        (m) =>
          typeof m.content === "string" &&
          m.content.startsWith("Answer the question in the user's language."),
      )
    ) {
      const data = JSON.parse(messages.find((m) => m.role === "user").content);
      comparisonInputs.push({ count: data.history.length, memories: data.memories.length });
    }
    history.push(messages.filter((m) => m.role === "assistant").map((m) => m.content));
    assert.equal(req.url, "/" + model + "/v1/chat/completions");
    models.push(model);
    const mode = responses.shift();
    const error = {
      message:
        mode === "unknown-model"
          ? "model_not_found (private diagnostic)"
          : "Service unavailable due to capacity (private diagnostic)",
    };
    if (typeof mode === "number") {
      res.writeHead(mode, {
        "content-type": "application/json",
        ...(mode === 429 ? { "retry-after": "60" } : {}),
        ...(mode === 504 ? { "x-should-retry": "false" } : {}),
      });
      return res.end(JSON.stringify({ error }));
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const send = (obj) => res.write("data: " + JSON.stringify(obj) + "\n\n");
    if (mode === "web-tool" || mode === "weather-tool" || mode === "schedule-tool") {
      const [name, args] =
        mode === "schedule-tool"
          ? [
              "create_scheduled_task",
              {
                name: "Rate",
                prompt: "Convert 200 JPY to CNY",
                scheduleKind: "once",
                intervalMinutes: 2,
              },
            ]
          : mode === "weather-tool"
            ? ["get_weather", { location: "道县", days: 1 }]
            : ["web_search", { query: "public docs" }];
      send({
        id: "test",
        model,
        choices: [
          {
            index: 0,
            delta: {
              role: "assistant",
              tool_calls: [
                {
                  index: 0,
                  id: "web_call",
                  type: "function",
                  function: { name, arguments: JSON.stringify(args) },
                },
              ],
            },
            finish_reason: "tool_calls",
          },
        ],
      });
      return res.end("data: [DONE]\n\n");
    }
    if (mode === "ok" || mode === "partial" || mode === "hold")
      send({
        id: "test",
        model,
        choices: [
          {
            index: 0,
            delta: { role: "assistant", content: mode === "hold" ? "partial reply " : "reply" },
            finish_reason: mode === "ok" ? "stop" : null,
          },
        ],
      });
    if (mode === "hold") {
      res.once("close", () => disconnected.push(model));
      return;
    }
    if (mode !== "ok") send({ error });
    res.end("data: [DONE]\n\n");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  let daemon;
  t.after(async () => {
    await daemon?.stop();
    server.closeAllConnections();
    server.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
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
  fs.writeFileSync(
    path.join(stateDir, "secrets.vault.json"),
    JSON.stringify({ "test.key": "example" }),
    { mode: 0o600 },
  );
  daemon = await startDaemon({ stateDir });
  let rpc = createLocalUdsClient(readDaemonDiscovery(stateDir));
  await rpc.providers.save({
    profiles: ["main", "light"].map((name) => ({
      name,
      modelId: name,
      provider: "openai-compatible",
      baseUrl: "http://127.0.0.1:" + server.address().port + "/" + name + "/v1",
      secretKeyName: "test.key",
    })),
  });
  const bot = await rpc.bots.create({ name: "Test", modelProfile: "main" });
  const scope = { workspaceId: bot.workspaceId, botId: bot.id };
  const input = () => ({ ...scope, requestId: randomUUID(), question: "Hello" });
  const usage = () => rpc.botStudio.usage(scope);
  const restart = async () => {
    await daemon.stop();
    daemon = await startDaemon({ stateDir });
    rpc = createLocalUdsClient(readDaemonDiscovery(stateDir));
    return rpc;
  };
  return {
    root,
    models,
    responses,
    history,
    rpc,
    scope,
    input,
    usage,
    restart,
    disconnected,
    comparisonInputs,
    tick: (at) => daemon.scheduler.tickOnce(at),
  };
}

test("removing a profile protects Bot defaults and leaves its shared key usable after restart", async (t) => {
  const { rpc, restart } = await chatFixture(t);
  const main = (await rpc.providers.list()).find((p) => p.name === "main");
  const source = { profileName: main.name, modelRevision: main.modelRevision };
  assert.equal(await rpc.providers.remove(source), "in-use");
  assert.equal(
    await rpc.providers.addModel({ ...source, name: "extra", modelId: "extra" }),
    "added",
  );
  const extra = (await rpc.providers.list()).find((p) => p.name === "extra");
  assert.equal(
    await rpc.providers.remove({ profileName: extra.name, modelRevision: extra.modelRevision }),
    "removed",
  );
  const reopened = await restart();
  assert.deepEqual(
    (await reopened.providers.list()).map((p) => [p.name, p.hasApiKey]),
    [
      ["main", true],
      ["light", true],
    ],
  );
});

test("an unknown chat endpoint or model reports configuration trouble without retrying or exposing details", async (t) => {
  const { rpc, responses, input, models } = await chatFixture(t);
  responses.push(404, "unknown-model");
  for (const request of [rpc.botWorkbench.chat, rpc.bots.ask]) {
    await assert.rejects(
      request(input()),
      (e) => e.code === "BAD_REQUEST" && e.message === "BOT_MODEL_ENDPOINT",
    );
  }
  assert.deepEqual(models, ["main", "main"]);
});

test("one thread can switch profiles across CLI, main and floating chat without changing the Bot", async (t) => {
  const { root, models, responses, history, rpc, scope, input, usage, restart } =
    await chatFixture(t);
  const [choice] = await rpc.botWorkbench.choices({});
  const light = choice.models.find((p) => p.name === "light");
  assert.equal(
    light.modelRevision,
    (await rpc.providers.list()).find((p) => p.name === "light").modelRevision,
  );
  assert.doesNotMatch(JSON.stringify(choice), /secretKeyName|test.key|apiKey|hasApiKey/);
  responses.push("ok", 503, "ok", "ok", "ok");
  const first = await rpc.bots.ask(input());
  const { threadId } = first;
  const second = {
    ...input(),
    threadId,
    modelProfile: "light",
    modelRevision: light.modelRevision,
  };
  const answer = await rpc.botWorkbench.chat(second);
  assert.equal(answer.answeredBy, "light");
  assert.equal(answer.threadId, threadId);
  assert.deepEqual(history[1], ["reply"]);
  assert.deepEqual(history[2], ["reply"]);
  assert.deepEqual(await rpc.botWorkbench.chat(second), answer);
  await assert.rejects(rpc.bots.ask({ ...second, modelProfile: "main" }), /BOT_REQUEST_CONFLICT/);
  await assert.rejects(
    rpc.bots.ask({ ...second, modelProfile: undefined, modelRevision: undefined }),
    /BOT_REQUEST_CONFLICT/,
  );
  await assert.rejects(
    rpc.bots.ask({ ...input(), modelProfile: "light", autoRoute: true }),
    /BOT_ROUTE_CONFLICT/,
  );
  await assert.rejects(
    rpc.bots.ask({ ...input(), modelProfile: "unknown" }),
    /BOT_PROFILE_NOT_FOUND/,
  );
  await assert.rejects(
    rpc.botWorkbench.chat({ ...input(), modelProfile: "light", modelRevision: "0".repeat(64) }),
    /BOT_MODEL_CHANGED/,
  );
  const cliArgs = [
    "bot",
    "ask",
    "--bot",
    scope.botId,
    "--model",
    "light",
    "--thread",
    threadId,
    "--message",
    "Continue",
    "--json",
    "--state-dir",
    root,
  ];
  let out = "";
  const cli = async (...args) =>
    runCli([...cliArgs, ...args], {
      stdout: (s) => (out += s),
      stderr: () => {},
      signal: AbortSignal.timeout(6000),
    });
  await assert.rejects(cli("--auto-route"), /Choose --model/);
  await cli();
  assert.equal(JSON.parse(out).answeredBy, "light");
  const last = await rpc.bots.ask({ ...input(), threadId });
  assert.equal(last.answeredBy, "main");
  assert.deepEqual(models, ["main", "light", "light", "light", "main"]);
  assert.deepEqual(history.at(-1), ["reply", "reply", "reply"]);
  assert.equal((await usage()).rows.find((r) => r.profile === "light").requests, 3);
  const fresh = await restart();
  assert.equal((await fresh.bots.list({}))[0].modelProfile, "main");
  assert.deepEqual(
    (await fresh.bots.history({ ...scope, threadId })).map((r) => r.answeredBy),
    ["main", "light", "light", "main"],
  );
  assert.deepEqual(await fresh.botWorkbench.chat(second), answer);
  assert.equal(models.length, 5);
});

test("switching models respects scope, profile revisions and the same Bot budget", async (t) => {
  const { models, responses, history, rpc, scope, input, usage } = await chatFixture(t);
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "kb-model-project-"));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const bot = await rpc.bots.bindFolder({ ...scope, rootPath: repo, access: "read" });
  const firstUsage = await usage();
  await rpc.botStudio.configure({
    ...scope,
    confirm: true,
    profileRevision: firstUsage.profileRevision,
    policy: {
      ...firstUsage.policy,
      dailyUsd: 1,
      rates: [{ profile: "main", input: 1, output: 1 }],
    },
  });
  responses.push("ok");
  const first = await rpc.bots.ask({ ...input(), projectIds: [bot.folders[0].id] });
  const follow = { ...input(), modelProfile: "light", threadId: first.threadId };
  await assert.rejects(rpc.botWorkbench.chat(follow), /BOT_BUDGET/);
  assert.deepEqual(models, ["main"]);
  const u = await usage();
  await rpc.botStudio.configure({
    ...scope,
    confirm: true,
    profileRevision: u.profileRevision,
    policy: { ...u.policy, dailyUsd: null },
  });
  responses.push("ok");
  const answer = await rpc.botWorkbench.chat(follow);
  assert.equal(answer.answeredBy, "light");
  assert.deepEqual(history.at(-1), []);
  const profiles = await rpc.providers.list();
  const old = profiles.find((p) => p.name === "light");
  await rpc.providers.save({
    profiles: profiles.map((p) => (p === old ? { ...p, modelId: "changed" } : p)),
  });
  await assert.rejects(
    rpc.bots.ask({ ...input(), modelProfile: "light", modelRevision: old.modelRevision }),
    /BOT_MODEL_CHANGED/,
  );
  await rpc.providers.save({
    profiles: profiles.map((p) => (p === old ? { ...p, secretKeyName: "missing.key" } : p)),
  });
  await assert.rejects(rpc.bots.ask({ ...input(), modelProfile: "light" }), /BOT_KEY_REQUIRED/);
  assert.deepEqual(
    (await rpc.botWorkbench.choices({}))[0].models.map((p) => p.name),
    ["main"],
  );
  assert.deepEqual(models, ["main", "light"]);
});

test("Bot chat meters bounded retries and only falls back from opt-in lightweight routing", async (t) => {
  const { models, responses, rpc, scope, input, usage } = await chatFixture(t);
  const configure = async (dailyTokens) => {
    const u = await usage();
    await rpc.botStudio.configure({
      ...scope,
      profileRevision: u.profileRevision,
      policy: { ...u.policy, lightProfile: "light", dailyTokens },
      confirm: true,
    });
  };
  await configure(null);
  const errorIs = (message) => (e) => e.code === "BAD_REQUEST" && e.message === message;
  responses.push(401, 402, 429, "partial", 504);
  await assert.rejects(rpc.botWorkbench.chat(input()), errorIs("BOT_MODEL_AUTH"));
  await assert.rejects(rpc.bots.ask(input()), errorIs("BOT_MODEL_QUOTA"));
  await assert.rejects(rpc.botWorkbench.chat(input()), errorIs("BOT_MODEL_BUSY"));
  await assert.rejects(rpc.bots.ask(input()), errorIs("BOT_MODEL_BUSY"));
  await assert.rejects(rpc.bots.ask(input()), errorIs("BOT_MODEL_TIMEOUT"));
  assert.deepEqual(models.splice(0), Array(5).fill("main"));
  responses.push("busy", "busy");
  await assert.rejects(rpc.botWorkbench.chat(input()), errorIs("BOT_MODEL_BUSY"));
  assert.deepEqual(models.splice(0), ["main", "main"]);
  assert.deepEqual(await rpc.bots.threads(scope), []);
  responses.push("busy", "ok");
  const question = input();
  const sent = await rpc.botWorkbench.chat(question);
  assert.equal(sent.answer, "reply");
  assert.deepEqual(await rpc.botWorkbench.chat(question), sent);
  assert.equal((await rpc.bots.history({ ...scope, threadId: sent.threadId })).length, 1);
  assert.deepEqual(models.splice(0), ["main", "main"]);
  responses.push(503, "ok");
  const reply = await rpc.bots.ask({ ...input(), autoRoute: true });
  assert.equal(reply.answeredBy, "main");
  assert.deepEqual(models.splice(0), ["light", "main"]);
  const { rows } = await usage();
  assert.equal(
    rows.reduce((n, r) => n + r.requests, 0),
    11,
  );
  await configure(rows.reduce((n, r) => n + r.input + r.output, 0) + 1);
  responses.push(503);
  await assert.rejects(rpc.botWorkbench.chat(input()), errorIs("BOT_BUDGET"));
  assert.deepEqual(models, ["main"]);
});

test(
  "stopping a streamed answer is scoped, cancels upstream and leaves no partial turn",
  { timeout: 12000 },
  async (t) => {
    const { rpc, scope, input, usage, models, responses, disconnected } = await chatFixture(t);
    for (const floating of [false, true]) {
      const q = input();
      const stop = { ...scope, requestId: q.requestId };
      responses.push("hold");
      const home = floating ? rpc.botWorkbench : rpc.bots;
      const other = floating ? rpc.bots : rpc.botWorkbench;
      const pending = assert.rejects(floating ? home.chat(q) : home.ask(q), /BOT_CHAT_STOPPED/);
      let preview;
      for (let n = 0; n < 150 && !preview; n++) {
        preview = await home.progress({ ...stop, afterLength: 0 });
        if (preview === null) await delay(10);
      }
      assert.equal(preview, "partial reply ");
      assert.equal(await other.progress(stop), null);
      const waiting = home.progress({ ...stop, afterLength: preview.length });
      assert.equal(await other.stop(stop), false);
      assert.equal(await home.stop({ ...stop, requestId: randomUUID() }), false);
      assert.equal(await home.stop({ ...stop, workspaceId: "ws_other" }), false);
      assert.equal(await home.stop(stop), true);
      await pending;
      assert.equal(await waiting, null);
      assert.equal(await home.progress(stop), null);
      assert.equal(await home.stop(stop), false);
      assert.equal(await rpc.bots.progress(stop), null);
      assert.deepEqual(await rpc.bots.threads(scope), []);
    }
    assert.deepEqual(models, ["main", "main"]);
    for (let i = 0; i < 100 && disconnected.length < 2; i++) await delay(10);
    assert.deepEqual(disconnected, models);
    assert.equal((await usage()).rows[0].requests, 2);
    responses.push("ok");
    const end = await rpc.bots.ask(input());
    assert.equal(end.answer, "reply");
    assert.equal(await rpc.bots.stop({ ...scope, requestId: end.requestId }), false);
    assert.equal((await rpc.bots.history({ ...scope, threadId: end.threadId })).length, 1);
  },
);

test("isolated comparisons pin destinations and memory versions, meter each answer and do not extend chat", async (t) => {
  const { rpc, scope, models, input, responses, history, usage, comparisonInputs } =
    await chatFixture(t);
  responses.push("ok");
  const { threadId } = await rpc.bots.ask(input());
  const q = { ...scope, projectIds: [], threadId, question: "Check this" };
  const { digest: prior } = await rpc.bots.consultPreview(q);
  await rpc.botLibrary.saveMemory({ ...scope, text: "Test preference", projectId: null });
  const context = await rpc.bots.consultPreview(q);
  assert.equal(context.memories.length, 1);
  const selected = (await rpc.botWorkbench.choices({}))[0].models.map(
    ({ name, modelRevision }) => ({ profileName: name, modelRevision }),
  );
  const request = {
    ...q,
    digest: context.digest,
    models: selected,
    requestId: randomUUID(),
    confirm: true,
    summary: false,
    memoryIds: [],
  };
  await assert.rejects(rpc.bots.consult({ ...request, digest: prior }), /BOT_REQUEST_CONFLICT/);
  await assert.rejects(
    rpc.bots.consult({ ...request, memoryIds: ["absent"] }),
    /BOT_REQUEST_CONFLICT/,
  );
  await assert.rejects(
    rpc.bots.consult({ ...request, models: [{ ...selected[0], modelRevision: "0".repeat(64) }] }),
    /BOT_MODEL_CHANGED/,
  );
  assert.equal(models.length, 1);
  responses.push("ok", "ok");
  const replies = await rpc.bots.consult(request);
  assert.equal(replies.length, 2);
  await assert.rejects(rpc.bots.consult(request), /BOT_REQUEST_CONFLICT/);
  assert.ok(replies.every((r) => r.answer === "reply"));
  assert.deepEqual(history.slice(-2), [[], []]);
  assert.deepEqual(comparisonInputs, [
    { count: 0, memories: 0 },
    { count: 0, memories: 0 },
  ]);
  const policy = await usage();
  assert.equal(
    policy.rows.reduce((n, r) => n + r.requests, 0),
    3,
  );
  await rpc.botStudio.configure({
    ...scope,
    profileRevision: policy.profileRevision,
    policy: { ...policy.policy, dailyTokens: 1000000 },
    confirm: true,
  });
  responses.push("ok", 429);
  const result = await rpc.bots.consult({
    ...request,
    requestId: randomUUID(),
    summary: true,
    memoryIds: [context.memories[0].id],
  });
  assert.equal(result[0].answer, "reply");
  assert.equal(result[1].error, "BOT_MODEL_BUSY");
  assert.deepEqual(comparisonInputs.slice(-2), [
    { count: 1, memories: 1 },
    { count: 1, memories: 1 },
  ]);
  assert.equal((await rpc.bots.history({ ...scope, threadId })).length, 1);
  const canceled = { ...request, requestId: randomUUID() };
  responses.push("hold");
  const pending = rpc.bots.consult(canceled);
  for (let i = 0; i < 100 && models.length < 6; i++) await delay(10);
  assert.equal(await rpc.bots.stopConsult({ ...scope, requestId: randomUUID() }), false);
  assert.equal(await rpc.bots.stopConsult({ ...scope, requestId: canceled.requestId }), true);
  assert.ok((await pending).every((r) => r.error === "BOT_CHAT_STOPPED"));
  assert.equal(models.length, 6);
});

test("one pinned backup can replace the retry, never a reviewed, partial or blocked send", async (t) => {
  const { rpc, input, models, responses, usage, scope } = await chatFixture(t);
  const [choice] = await rpc.botWorkbench.choices({});
  const pin = (name) => ({
    modelProfile: name,
    modelRevision: choice.models.find((p) => p.name === name).modelRevision,
  });
  const ask = () => ({ ...input(), ...pin("main"), fallback: pin("light") });
  for (const invalid of [
    { ...ask(), autoRoute: true },
    { ...ask(), modelRevision: undefined },
    { ...ask(), fallback: pin("main") },
    { ...ask(), contextDigest: "f".repeat(64) },
  ])
    await assert.rejects(rpc.bots.ask(invalid), /BOT_ROUTE_CONFLICT/);
  await assert.rejects(
    rpc.botWorkbench.chat({
      ...ask(),
      fallback: { ...pin("light"), modelRevision: "0".repeat(64) },
    }),
    /BOT_MODEL_CHANGED/,
  );
  assert.equal(models.length, 0);
  responses.push(503, "ok");
  const q = ask();
  const turn = await rpc.bots.ask(q);
  assert.equal(turn.answeredBy, "light");
  assert.equal("fallback" in turn, false);
  assert.deepEqual(await rpc.bots.ask(q), turn);
  await assert.rejects(rpc.bots.ask({ ...q, fallback: undefined }), /BOT_REQUEST_CONFLICT/);
  assert.deepEqual(models.splice(0), ["main", "light"]);
  assert.equal((await rpc.bots.history({ ...scope, threadId: turn.threadId })).length, 1);
  responses.push(503, 503);
  await assert.rejects(rpc.botWorkbench.chat(ask()), /BOT_MODEL_BUSY/);
  assert.deepEqual(models.splice(0), ["main", "light"]);
  responses.push(401, 402, 429, "partial", 504);
  for (const error of ["AUTH", "QUOTA", "BUSY", "BUSY", "TIMEOUT"]) {
    await assert.rejects(rpc.bots.ask(ask()), new RegExp("BOT_MODEL_" + error));
  }
  assert.deepEqual(models.splice(0), Array(5).fill("main"));
  const stats = await usage();
  assert.equal(
    stats.rows.reduce((sum, row) => sum + row.requests, 0),
    9,
  );
  await rpc.botStudio.configure({
    ...scope,
    profileRevision: stats.profileRevision,
    confirm: true,
    policy: {
      ...stats.policy,
      dailyTokens: stats.rows.reduce((sum, row) => sum + row.input + row.output, 0) + 1,
    },
  });
  responses.push(503);
  await assert.rejects(rpc.botWorkbench.chat(ask()), /BOT_BUDGET/);
  assert.deepEqual(models, ["main"]);
});

test("natural weather uses the normal model tool round and failed lookups can fall through", async (t) => {
  const { rpc, input, models, responses } = await chatFixture(t);
  const requests = [];
  const originalFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (String(url).startsWith("http://127.0.0.1:")) return originalFetch(url, options);
    const u = new URL(String(url));
    requests.push(u);
    if (u.hostname === "photon.komoot.io") return Response.json({ features: [] });
    if (u.hostname === "geocoding-api.open-meteo.com") {
      if (u.searchParams.get("name") === "看下道县") return Response.json({ results: [] });
      if (u.searchParams.get("name") !== "道县") return new Response(null, { status: 503 });
      return Response.json({
        results: [{ name: "道县", admin1: "湖南省", latitude: 25.47, longitude: 111.6 }],
      });
    }
    return Response.json({ current: { temperature_2m: 12, weather_code: 1 } });
  });
  responses.push("weather-tool", "ok");
  const turn = await rpc.bots.ask({ ...input(), question: "看下道县的天气" });
  assert.equal(turn.answeredBy, "main");
  assert.deepEqual(models, ["main", "main"]);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].searchParams.get("name"), "道县");
  assert.equal(requests[1].searchParams.get("forecast_days"), "1");
  const unavailable = await rpc.bots.ask({
    ...input(),
    question: "/weather Madrid",
    uiLocale: "en",
  });
  assert.match(unavailable.answer, /unavailable/);
  assert.equal(requests[2].searchParams.get("name"), "Madrid");
  assert.equal(requests.length, 3);
  assert.deepEqual(models, ["main", "main"]);
  responses.push("weather-tool", "ok");
  const fallback = await rpc.bots.ask({ ...input(), question: "/weather 看下道县" });
  assert.equal(fallback.answeredBy, "main");
  assert.equal(fallback.answer, "reply");
  assert.deepEqual(
    requests
      .slice(3)
      .map((u) => u.searchParams.get("name") ?? u.searchParams.get("q") ?? u.pathname),
    ["看下道县", "看下道县", "道县", "/v1/forecast"],
  );
  assert.deepEqual(models, ["main", "main", "main", "main"]);
});

test("a direct exchange query stores a dated answer once without invoking a chat model", async (t) => {
  const { rpc, scope, input, models } = await chatFixture(t);
  const requests = [];
  const originalFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (String(url).startsWith("http://127.0.0.1:")) return originalFetch(url, options);
    requests.push(String(url));
    return Response.json({ date: "2026-12-11", base: "CNY", quote: "USD", rate: 0.14 });
  });
  const question = { ...input(), question: "CNY/USD", uiLocale: "zh-CN" };
  const turn = await rpc.bots.ask(question);
  assert.match(turn.answer, /1 CNY ≈ 0.14 USD/);
  assert.match(turn.answer, /2026-12-11 参考汇率/);
  await assert.rejects(rpc.bots.ask({ ...question, uiLocale: "es" }), /BOT_REQUEST_CONFLICT/);
  assert.deepEqual(await rpc.bots.ask(question), turn);
  const history = await rpc.bots.history({ ...scope, threadId: turn.threadId });
  assert.equal(history.length, 1);
  assert.equal(history[0].answer, turn.answer);
  assert.deepEqual(requests, ["https://api.frankfurter.dev/v2/rate/CNY/USD"]);
  assert.deepEqual(models, []);
});

test("delayed lookups remember the model that drafted them and surface delivery failures", async (t) => {
  const { rpc, input, scope, responses, models, tick, restart } = await chatFixture(t);
  const [choice] = await rpc.botWorkbench.choices({});
  const pin = (name) => ({
    modelProfile: name,
    modelRevision: choice.models.find((p) => p.name === name).modelRevision,
  });
  const q = { ...input(), question: "2分钟后给我查下200JPY是多少CNY发我", ...pin("light") };
  responses.push("schedule-tool", "ok");
  const turn = await rpc.bots.ask(q);
  const [draft] = await rpc.botAutomations.list(scope);
  assert.equal(draft.modelSource, "conversation");
  assert.equal(draft.modelProfile, "light");
  assert.equal(draft.threadId, turn.threadId);
  assert.equal(draft.latestRun, undefined);
  assert.equal(
    await rpc.providers.remove({ profileName: "light", modelRevision: pin("light").modelRevision }),
    "in-use",
  );
  const target = { ...scope, id: draft.id };
  const enabled = await rpc.botAutomations.act({
    ...target,
    version: draft.version,
    confirmDigest: draft.digest,
    action: "enable",
  });
  await rpc.bots.update({ ...scope, modelProfile: "light" });
  const client = await restart();
  await client.bots.update({ ...scope, modelProfile: "main" });
  responses.push(401);
  await tick(Date.parse(enabled.nextAt));
  const latest = async () =>
    (await client.botAutomations.list(scope)).find((row) => row.id === draft.id).latestRun;
  for (let i = 0; i < 100 && (await latest())?.status === "dispatching"; i++) await delay(20);
  assert.deepEqual(await latest(), { status: "failed", reason: "dispatch_failed" });
  assert.deepEqual(models, ["light", "light", "light"]);
  await tick(Date.parse(enabled.nextAt) + 120000);
  assert.equal((await client.botAutomations.history(target)).length, 1);
  assert.equal((await client.bots.history({ ...scope, threadId: turn.threadId })).length, 1);
  responses.push(503, "schedule-tool", "ok");
  const fallback = await client.bots.ask({
    ...input(),
    question: q.question,
    ...pin("main"),
    fallback: pin("light"),
  });
  const [second] = await client.botAutomations.list(scope);
  assert.equal(second.threadId, fallback.threadId);
  assert.equal(second.modelProfile, "light");
});

test("chat shortcuts work on the first turn, use the current Bot and never send reminders to the model", async (t) => {
  const { rpc, scope, input, models } = await chatFixture(t);
  const q = { ...input(), question: "2分钟后给我发个hello" };
  const turn = await rpc.bots.ask(q);
  assert.match(turn.answer, /确认/);
  assert.deepEqual(await rpc.bots.ask(q), turn);
  const drafts = await rpc.botAutomations.list(scope);
  assert.equal(drafts.length, 1);
  const draft = drafts[0];
  assert.equal(draft.threadId, turn.threadId);
  assert.equal(draft.delivery, "message");
  assert.equal(draft.prompt, "hello");
  assert.equal(draft.maxRuns, 1);
  assert.equal(draft.schedule.intervalSeconds, 120);
  assert.equal(draft.status, "draft");
  const other = await rpc.bots.create({ name: "Other", modelProfile: "light" });
  const second = { workspaceId: other.workspaceId, botId: other.id };
  assert.deepEqual(await rpc.botAutomations.list(second), []);
  const list = await rpc.bots.ask({ ...input(), ...second, question: "我的提醒" });
  assert.match(list.answer, /暂无/);
  const time = await rpc.bots.ask({ ...input(), ...second, question: "现在几点了？" });
  assert.match(time.answer, /\d+:\d+/);
  await assert.rejects(
    rpc.botAutomations.act({
      ...second,
      id: draft.id,
      version: draft.version,
      confirmDigest: draft.digest,
      action: "enable",
    }),
  );
  const enabled = await rpc.botAutomations.act({
    ...scope,
    id: draft.id,
    version: draft.version,
    confirmDigest: draft.digest,
    action: "enable",
  });
  assert.equal(enabled.status, "enabled");
  assert.deepEqual(models, []);
});

test("Pi chat requests scoped approval via RPC and keeps a declined query out of persisted history", async (t) => {
  const { rpc, scope, input, responses, restart } = await chatFixture(t);
  const web = (await rpc.botMcp.catalog(scope)).find((s) => s.kind === "web");
  assert.ok(web && !web.grant);
  await rpc.botMcp.configure({
    ...scope,
    key: web.key,
    revision: web.revision,
    allowed: ["web_search"],
    skills: [],
    scheduled: false,
    confirm: true,
  });
  responses.push("web-tool", "ok");
  const request = { ...input(), question: "Search the web for public docs" };
  const answer = rpc.bots.ask(request);
  const activity = { ...scope, requestId: request.requestId };
  let pending;
  for (let i = 0; i < 100 && !pending; i++) {
    await delay(50);
    [pending] = await rpc.botMcp.activity(activity);
  }
  assert.equal(pending?.status, "pending");
  assert.equal(pending.review, '{"query":"public docs"}');
  await rpc.botMcp.decide({ ...scope, id: pending.id, digest: pending.digest, approve: false });
  assert.equal((await answer).answer, "reply");
  const next = await restart();
  const [event] = await next.botMcp.activity(activity);
  assert.equal(event.status, "denied");
  assert.equal(event.review, undefined);
  assert.ok(!JSON.stringify(event).includes("public docs"));
});
