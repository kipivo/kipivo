import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDockerProvider, dockerSandboxNames } from "../apps/api/src/sandbox/docker";
import { harness, login } from "../apps/api/test/harness";

const image = process.env.SANDBOX_DOCKER_IMAGE ?? "kipivo-sandbox:local";
const sandboxHost = process.env.SANDBOX_SMOKE_HOST ?? "host.docker.internal";
const temp = await mkdtemp(join(tmpdir(), "kipivo-docker-smoke-"));
const computers: string[] = [];
let app: Awaited<ReturnType<typeof harness>> | undefined;
let gitServer: ReturnType<typeof Bun.serve> | undefined;

function command(args: string[], cwd?: string) {
  const result = Bun.spawnSync(args, { cwd });
  assert.equal(result.exitCode, 0, `${args.slice(0, 2).join(" ")}: ${result.stderr}`);
  return result.stdout.toString().trim();
}

async function wait<T>(read: () => Promise<T> | T, ready: (value: T) => boolean, title: string) {
  const deadline = Date.now() + 45_000;
  let value: T;
  do {
    value = await read();
    if (ready(value)) return value;
    await Bun.sleep(100);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${title}: ${JSON.stringify(value)}`);
}

function dockerState(id: string) {
  return command([
    "docker",
    "container",
    "inspect",
    "--format",
    "{{.State.Running}}",
    dockerSandboxNames(id).container,
  ]);
}

try {
  command(["docker", "image", "inspect", image]);
  const repo = join(temp, "checkout");
  const bare = join(temp, "fixture.git");
  command(["git", "init", "-b", "main", repo]);
  await Bun.write(join(repo, ".kipivo.toml"), '[checks]\nverify = "test -s kipivo-result.txt"\n');
  command(["git", "add", "."], repo);
  command(
    [
      "git",
      "-c",
      "user.name=Sandbox Smoke",
      "-c",
      "user.email=smoke@example.test",
      "commit",
      "-m",
      "Initial fixture",
    ],
    repo,
  );
  command(["git", "clone", "--bare", repo, bare]);
  command(["git", "update-server-info"], bare);
  gitServer = Bun.serve({
    hostname: "0.0.0.0",
    port: 0,
    async fetch(request) {
      const pathname = new URL(request.url).pathname;
      if (
        !/^\/fixture\.git\/(?:HEAD|info\/refs|objects\/[a-z0-9./-]+)$/.test(pathname) ||
        pathname.includes("..")
      )
        return new Response(null, { status: 404 });
      const file = Bun.file(join(temp, pathname.slice(1)));
      return (await file.exists()) ? new Response(file) : new Response(null, { status: 404 });
    },
  });
  const getAppUrl = () => {
    if (!app) throw new Error("Sandbox smoke API hasn't started");
    return `http://${sandboxHost}:${app.url.port}`;
  };
  app = await harness({
    hostname: "0.0.0.0",
    sandbox: {
      provider: createDockerProvider({ image, executor: "mock" }),
      controlPlaneUrl: getAppUrl,
      registrationSecret: "sandbox-smoke-registration-fixture",
      maintenanceMs: 500,
      idleMs: 4_000,
    },
  });
  const { client, workspace } = await login(app.url);
  const workspaceId = workspace.id;
  const project = await client.projects.create({
    workspaceId,
    name: "Docker fixture",
    repoUrl: `http://${sandboxHost}:${gitServer.port}/fixture.git`,
    defaultBranch: "main",
  });
  const bot = await client.bots.create({
    workspaceId,
    name: "Docker fixture Bot",
    defaultExecutor: "mock",
    defaultProjectId: project.id,
    rolePrompt: "Use the mock executor.",
  });
  const computer = await client.sandbox.configure({ botId: bot.id, scope: "team" });
  assert.ok(computer);
  computers.push(computer.id);
  assert.equal(computer.state, "suspended");
  assert.notEqual(
    Bun.spawnSync(["docker", "container", "inspect", dockerSandboxNames(computer.id).container], {
      stderr: "ignore",
      stdout: "ignore",
    }).exitCode,
    0,
    "configuration must not start a container",
  );

  const workspaceComputer = async () =>
    (await client.sandbox.list({ workspaceId })).find(({ id }) => id === computer.id);
  const result = await client.messages.send({
    botId: bot.id,
    content: "Write through the Sandbox Docker runner",
  });
  assert.ok(result.runId);
  const runId = result.runId;
  const readRun = () => client.runs.get({ runId });
  const run = await wait(
    readRun,
    ({ status }) => ["awaiting_review", "failed"].includes(status),
    "sandbox run reaching review",
  );
  assert.equal(run.status, "awaiting_review", JSON.stringify(run));
  const sandboxRunner = (await client.runners.list({ workspaceId })).find(
    ({ id }) => id === run.runnerId,
  );
  assert.equal(sandboxRunner?.kind, "sandbox");
  assert.equal(sandboxRunner?.online, true);
  assert.equal(dockerState(computer.id), "true");
  const artifacts = await client.runs.listArtifacts({ runId });
  assert.match(artifacts.find(({ kind }) => kind === "diff")?.content ?? "", /kipivo-result\.txt/);
  assert.match(artifacts.find(({ kind }) => kind === "checks")?.content ?? "", /verify/);
  await wait(workspaceComputer, (item) => item?.state === "suspended", "sandbox sleeping");
  assert.equal(dockerState(computer.id), "false");
  command(["docker", "volume", "inspect", dockerSandboxNames(computer.id).volume]);

  const approval = (await client.approvals.list({ botId: bot.id })).find(
    ({ runId: approvalRunId, kind }) => approvalRunId === runId && kind === "merge_diff",
  );
  assert.ok(approval && run.headSha);
  await client.approvals.decide({
    approvalId: approval.id,
    decision: "approve",
  });
  await wait(
    readRun,
    ({ status }) => status === "merged",
    "sandbox waking and merging the persisted checkout",
  );
  await wait(
    async () => ({
      state: (await workspaceComputer())?.state,
      docker: dockerState(computer.id),
    }),
    ({ state, docker }) => state === "suspended" && docker === "false",
    "sandbox sleeping after merge",
  );
  console.info(
    "Sandbox smoke passed (lazy Docker startup, runner WS, Diff, checks, persistent checkout, and idle suspension)",
  );
} finally {
  await app?.close();
  await gitServer?.stop(true);
  for (const id of computers) {
    const { container, volume } = dockerSandboxNames(id);
    Bun.spawnSync(["docker", "container", "rm", "--force", container], {
      stderr: "ignore",
      stdout: "ignore",
    });
    Bun.spawnSync(["docker", "volume", "rm", volume], { stderr: "ignore", stdout: "ignore" });
  }
  await rm(temp, { recursive: true, force: true });
}
