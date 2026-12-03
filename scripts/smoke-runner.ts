import assert from "node:assert/strict";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SQL } from "bun";
import { contract, streamRunEvent } from "../packages/protocol/src";
import { createControlPlane } from "../apps/api/src/app";
import { connectDb, localDatabaseUrl } from "@kipivo/db/factory";
import { migrateDb } from "@kipivo/db/migrate";
import { defaultRedisUrl } from "../apps/api/src/realtime";

type Schema<T> = { parse(input: unknown): T };
const root = join(import.meta.dir, "..");
const build = Bun.spawnSync(["cargo", "build", "--locked", "-p", "kipivo-cli"], {
  cwd: root,
  stdout: "inherit",
  stderr: "inherit",
});
assert.equal(build.exitCode, 0);
const binary = join(process.env.CARGO_TARGET_DIR ?? join(root, "target"), "debug", "kipivo");
const sandbox = mkdtempSync(join(tmpdir(), "kipivo-smoke-"));
const repo = join(sandbox, "repo");
const kipivoHome = join(sandbox, "kipivo");
const env = { ...process.env, KIPIVO_HOME: kipivoHome };
const dbUrl = new URL(process.env.TEST_DATABASE_URL ?? localDatabaseUrl);
const owner = new SQL(dbUrl.href);
const dbName = `kipivo_smoke_${Bun.randomUUIDv7().replaceAll("-", "")}`;
let created = false;
let db: ReturnType<typeof connectDb> | undefined;
let app: Awaited<ReturnType<typeof createControlPlane>> | undefined;
let daemon: Bun.Subprocess | undefined;
let login: Bun.Subprocess | undefined;

function command(...args: string[]) {
  const result = Bun.spawnSync(args, { cwd: repo, env });
  assert.equal(result.exitCode, 0, `${args[0]} ${args[1]}: ${result.stderr.toString()}`);
  return result.stdout.toString().trim();
}

async function until<T>(
  get: () => Promise<T>,
  ready: (value: T) => boolean,
  label: string,
  timeoutMs = 20_000,
) {
  const deadline = Date.now() + timeoutMs;
  let last: T;
  do {
    last = await get();
    if (ready(last)) return last;
    await Bun.sleep(75);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${label}: ${JSON.stringify(last)}`);
}

async function stop(process?: Bun.Subprocess) {
  if (!process || process.exitCode !== null) return;
  process.kill();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      process.exited,
      new Promise<void>((done) => (timer = setTimeout(done, 3000))),
    ]);
    if (process.exitCode === null) process.kill("SIGKILL");
    await process.exited;
  } finally {
    clearTimeout(timer);
  }
}

try {
  mkdirSync(repo);
  command("git", "init", "-b", "main");
  command("git", "config", "user.name", "Kipivo Smoke");
  command("git", "config", "user.email", "smoke@example.test");
  command("git", "remote", "add", "origin", "https://example.test/kipivo-smoke.git");
  await Bun.write(join(repo, ".kipivo.toml"), '[checks]\nverify = "test -s kipivo-result.txt"\n');
  command("git", "add", ".kipivo.toml");
  command("git", "commit", "-m", "Initial commit");
  const initial = command("git", "rev-parse", "HEAD");

  await owner.unsafe(`create database "${dbName}"`);
  created = true;
  dbUrl.pathname = `/${dbName}`;
  db = connectDb(dbUrl.href);
  await migrateDb(db.db);
  const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const { origin } = probe.url;
  const port = probe.port;
  await probe.stop(true);
  app = await createControlPlane({
    db: db.db,
    port,
    redisUrl: process.env.TEST_REDIS_URL ?? defaultRedisUrl,
    sweepMs: 50,
    auth: { baseUrl: origin, secret: Bun.randomUUIDv7(), devLogin: true },
  });

  async function post(path: string, body: unknown, cookie?: string) {
    const response = await fetch(new URL(path, origin), {
      method: "POST",
      headers: { "content-type": "application/json", origin, ...(cookie ? { cookie } : {}) },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5_000),
    });
    assert.ok(response.ok, `${path}: ${response.status} ${await response.clone().text()}`);
    return response;
  }

  const session = await post("/api/auth/dev-login", { username: "smoke" });
  const cookie = session.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
  function rpc<I, O>(
    name: string,
    procedure: { "~orpc": { inputSchema?: Schema<I>; outputSchema?: Schema<O> } },
  ) {
    const { inputSchema, outputSchema } = procedure["~orpc"];
    assert.ok(inputSchema && outputSchema);
    return async (input: I) => {
      const response = await post(
        `/rpc/${name.replaceAll(".", "/")}`,
        { json: inputSchema.parse(input) },
        cookie,
      );
      return outputSchema.parse(((await response.json()) as { json: unknown }).json);
    };
  }

  async function authorizeDevice(args: string[], action: "approve-runner" | "approve-user") {
    const user = action === "approve-user";
    const device = Bun.spawn([binary, ...args, "--no-open"], {
      cwd: repo,
      env: { ...env, KIPIVO_API_URL: origin },
      stdout: user ? "inherit" : "pipe",
      stderr: user ? "pipe" : "inherit",
    });
    login = device;
    const instructionsStream = user ? device.stderr : device.stdout;
    assert.ok(instructionsStream);
    const deviceReader = instructionsStream.getReader();
    let instructions = "";
    try {
      await until(
        async () => {
          const { value, done } = await Promise.race([
            deviceReader.read(),
            Bun.sleep(5_000).then(() => {
              throw new Error("CLI did not print verification instructions");
            }),
          ]);
          assert.ok(!done, "CLI exited before printing verification instructions");
          instructions += new TextDecoder().decode(value);
          return instructions;
        },
        (output) => /^Open \S+ and enter code \S+\r?\n/m.test(output),
        "device code",
      );
    } finally {
      deviceReader.releaseLock();
    }
    const [, verificationUrl, userCode] =
      /^Open (\S+) and enter code (\S+)/m.exec(instructions) ?? [];
    assert.ok(verificationUrl && userCode, instructions);
    const page = await fetch(verificationUrl, { headers: { cookie } });
    assert.ok(page.ok);
    const csrf = /name="csrf" value="([^"]+)"/.exec(await page.text())?.[1];
    const formCookie = page.headers.getSetCookie()[0]?.split(";")[0];
    assert.ok(csrf && formCookie);

    const submit = (action: string) =>
      fetch(verificationUrl, {
        method: "POST",
        headers: { cookie: `${cookie}; ${formCookie}`, origin },
        body: new URLSearchParams({ csrf, action, user_code: userCode }),
      });
    const review = await submit("review");
    assert.ok(review.ok);
    assert.ok((await review.text()).includes(`value="${action}"`));
    const approved = await submit(action);
    assert.equal(approved.status, 200);
    await until(
      async () => device.exitCode,
      (code) => code !== null,
      "device login",
    );
    assert.equal(device.exitCode, 0);
  }

  async function cli(...args: string[]) {
    const child = Bun.spawn([binary, "--json", ...args], {
      cwd: repo,
      env,
      stdout: "pipe",
      stderr: "inherit",
      signal: AbortSignal.timeout(30_000),
    });
    const [output, result] = await Promise.all([new Response(child.stdout).text(), child.exited]);
    assert.equal(result, 0, `kipivo ${args[0]} failed: ${output}`);
    return output
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
  }

  await authorizeDevice(["login", "--name", "Smoke runner"], "approve-runner");
  await authorizeDevice(["auth", "login"], "approve-user");
  assert.equal(statSync(join(kipivoHome, "user-session.json")).mode & 0o777, 0o600);
  assert.equal((await cli("auth", "status"))[0]?.authenticated, true);
  assert.equal(statSync(join(kipivoHome, "credentials")).mode & 0o777, 0o600);

  const [workspace] = await rpc("workspaces.list", contract.workspaces.list)({});
  assert.ok(workspace);
  const runners = () => rpc("runners.list", contract.runners.list)({ workspaceId: workspace.id });
  const startDaemon = () =>
    Bun.spawn([binary, "daemon", "--executor", "mock"], {
      cwd: repo,
      env,
      stdout: "inherit",
      stderr: "inherit",
    });
  const waitForOnline = () =>
    until(
      runners,
      (items) =>
        items.some((runner) => runner.online && runner.capabilities?.executors.includes("mock")),
      "runner online",
    );
  daemon = startDaemon();
  await waitForOnline();
  assert.match(command(binary, "status"), /Daemon: running/);
  const linking = Bun.spawn([binary, "link"], {
    cwd: repo,
    env,
    stdout: "pipe",
    stderr: "inherit",
  });
  const link = await new Response(linking.stdout).text();
  assert.equal(await linking.exited, 0);
  const projectId = /Linked project (\S+)/.exec(link)?.[1];
  assert.ok(projectId);
  const prompt = "Write the initial result";
  const feedback = "Add a follow-up file";
  const read = (runId: string) => rpc("runs.get", contract.runs.get)({ runId });
  const worktree = (runId: string) => join(kipivoHome, "worktrees", projectId, runId);
  const localRun = (runId: string) => join(kipivoHome, "runs", runId);
  async function review(runId: string) {
    const run = await until(
      () => read(runId),
      (value) => ["awaiting_review", "failed"].includes(value.status),
      "reviewable run",
    );
    assert.equal(run.status, "awaiting_review", JSON.stringify(run));
    const artifacts = await rpc("runs.listArtifacts", contract.runs.listArtifacts)({ runId });
    const events = await rpc("listEvents", contract.listEvents)({ runId, afterSeq: 0 });
    assert.deepEqual(
      events.map(({ seq }) => seq),
      events.map((_, index) => index + 1),
    );
    const executorCompleted = events.findIndex(({ kind }) => kind === "executor.completed");
    assert.ok(executorCompleted > 1);
    assert.equal(events[0]?.kind, "executor.started");
    assert.deepEqual(
      events.slice(executorCompleted + 1).map(({ kind }) => kind),
      ["check.started", "check.completed"],
    );
    const steps = events.slice(1, executorCompleted).map((event) => streamRunEvent.parse(event));
    assert.ok(steps.some(({ kind }) => kind === "agent.message"));
    const toolStart = steps.find((step) => step.kind === "tool.started");
    const toolEnd = steps.find((step) => step.kind === "tool.completed");
    assert.ok(toolStart && toolEnd && toolStart.seq < toolEnd.seq);
    assert.equal(toolStart.payload.toolCallId, toolEnd.payload.toolCallId);
    assert.ok(steps.some(({ kind }) => kind === "file.changed"));
    const checks = artifacts.find(({ kind }) => kind === "checks");
    const diff = artifacts.find(({ kind }) => kind === "diff");
    assert.ok(checks && diff && !checks.truncated && !diff.truncated);
    assert.deepEqual(
      JSON.parse(checks.content).map(({ name, status }: { name: string; status: string }) => [
        name,
        status,
      ]),
      [["verify", "passed"]],
    );
    assert.ok(diff.content.includes(`+${prompt}`), diff.content);
    return { run, diff: diff.content };
  }

  const watched = await cli("run", prompt, "--project", projectId, "--executor", "mock", "--watch");
  const lastUpdate = watched.find(
    (item) => item.type === "run" && item.run.status === "awaiting_review",
  );
  assert.ok(lastUpdate?.run.id, "CLI reached human review");
  assert.ok(watched.some((item) => item.type === "event" && item.event.kind === "check.completed"));
  const first = await read(lastUpdate.run.id);
  await review(first.id);
  assert.ok(existsSync(worktree(first.id)));
  const child = await rpc("runs.reject", contract.runs.reject)({ runId: first.id, feedback });
  assert.equal(child.parentRunId, first.id);
  await until(
    async () => existsSync(worktree(first.id)) || existsSync(localRun(first.id)),
    (present) => !present,
    "online cleanup of the rejected worktree and event spool",
    5_000,
  );
  const second = await review(child.id);
  assert.ok(second.diff.includes(`+${feedback}`), second.diff);
  assert.ok(second.run.headSha);
  await stop(daemon);
  await until(runners, (items) => items.every((runner) => !runner.online), "runner offline");
  const [approved] = await cli("runs", "approve", child.id, "--head-sha", second.run.headSha);
  assert.equal(approved.status, "merging");
  daemon = startDaemon();
  await waitForOnline();
  const merged = await until(
    () => read(child.id),
    (run) => run.status !== "merging",
    "merge result",
  );
  assert.equal(merged.status, "merged", JSON.stringify(merged));
  assert.equal(command("git", "rev-parse", "HEAD"), merged.mergedSha);
  assert.equal(
    command("git", "rev-list", "--parents", "-1", "HEAD"),
    `${merged.mergedSha} ${initial}`,
  );
  assert.equal(command("git", "status", "--porcelain"), "");
  assert.equal(readFileSync(join(repo, "kipivo-result.txt"), "utf8"), `${prompt}\n`);
  assert.equal(readFileSync(join(repo, "kipivo-feedback.txt"), "utf8"), `${feedback}\n`);
  await until(
    async () =>
      [first.id, child.id].filter((id) => existsSync(worktree(id)) || existsSync(localRun(id))),
    (ids) => !ids.length,
    "worktree cleanup",
  );
  assert.equal((await read(first.id)).status, "rejected");
  console.log(
    "Runner and CLI smoke passed (device authorization, dispatch, watch, review, squash and cleanup)",
  );
} finally {
  try {
    try {
      await app?.close();
    } finally {
      await Promise.all([stop(daemon), stop(login)]);
    }
  } finally {
    try {
      await db?.close();
      if (created) await owner.unsafe(`drop database "${dbName}" with (force)`);
    } finally {
      await owner.close();
      rmSync(sandbox, { recursive: true, force: true });
    }
  }
}
