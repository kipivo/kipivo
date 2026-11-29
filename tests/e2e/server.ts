import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, resolve, join } from "node:path";
import { SQL } from "bun";
import { createControlPlane } from "../../apps/api/src/app";
import { connectDb, localDatabaseUrl } from "../../apps/api/src/db";
import { localFsStorage } from "../../apps/api/src/storage/adapter";
import { migrateDb } from "../../apps/api/src/db/migrate";
import { defaultRedisUrl } from "../../apps/api/src/realtime";
import { createTransport } from "../../packages/client/src/transport";

const fixture = process.env.KIPIVO_E2E_DIRECTORY;
assert.ok(fixture, "Run this fixture through bun run test:e2e");
const root = resolve(import.meta.dir, "../..");
const repo = join(fixture, "repo");
const home = join(fixture, "kipivo");
const env = { ...process.env, KIPIVO_HOME: home };
const webPort = process.env.KIPIVO_E2E_PORT ?? "4173";
const webOrigin = `http://127.0.0.1:${webPort}`;
const dbUrl = new URL(process.env.TEST_DATABASE_URL ?? localDatabaseUrl);
const admin = new SQL(dbUrl.href);
const dbName = `kipivo_e2e_${crypto.randomUUID().replaceAll("-", "")}`;
let created = false;
let db: ReturnType<typeof connectDb> | undefined;
let app: Awaited<ReturnType<typeof createControlPlane>> | undefined;
let daemon: Bun.Subprocess | undefined;
let web: Bun.Subprocess | undefined;
let stop: () => void;
const shutdown = new Promise<void>((done) => {
  stop = done;
});
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => stop());

function command(cwd: string, ...args: string[]) {
  const result = Bun.spawnSync(args, { cwd, env });
  assert.equal(result.exitCode, 0, `${args.join(" ")}: ${result.stderr.toString()}`);
  return result.stdout.toString().trim();
}

async function stopChild(child?: Bun.Subprocess) {
  if (!child || child.exitCode !== null) return;
  child.kill();
  const timeout = setTimeout(() => child.kill("SIGKILL"), 2500);
  try {
    await child.exited;
  } finally {
    clearTimeout(timeout);
  }
}

try {
  command(root, "cargo", "build", "--locked", "-p", "kipivo-cli");
  const binary = resolve(root, process.env.CARGO_TARGET_DIR ?? "target", "debug", "kipivo");
  await mkdir(repo);
  await mkdir(home, { mode: 0o700 });
  command(repo, "git", "init", "-b", "main");
  command(repo, "git", "config", "user.name", "Kipivo E2E");
  command(repo, "git", "config", "user.email", "e2e@example.test");
  command(repo, "git", "config", "commit.gpgsign", "false");
  command(repo, "git", "remote", "add", "origin", "https://example.test/golden-repo.git");
  // The check stays in progress until Playwright has observed a live timeline event.
  const gate = join(fixture, "release-check");
  const quotedGate = `'${gate.replaceAll("'", "'\\''")}'`;
  const check = `attempt=0; until test -f ${quotedGate}; do attempt=$((attempt + 1)); test "$attempt" -lt 90 || exit 1; sleep 1; done; test -s kipivo-result.txt`;
  await Bun.write(join(repo, ".kipivo.toml"), `[checks]\nverify = ${JSON.stringify(check)}\n`);
  command(repo, "git", "add", ".kipivo.toml");
  command(repo, "git", "commit", "-m", "Initial commit");

  await admin.unsafe(`create database "${dbName}"`);
  created = true;
  dbUrl.pathname = `/${dbName}`;
  db = connectDb(dbUrl.href);
  await migrateDb(db.db);
  app = await createControlPlane({
    db: db.db,
    redisUrl: process.env.TEST_REDIS_URL ?? defaultRedisUrl,
    sweepMs: 50,
    storage: { adapter: localFsStorage(join(fixture, "files")) },
    auth: { baseUrl: webOrigin, secret: crypto.randomUUID(), devLogin: true },
  });
  const login = await fetch(new URL("/api/auth/dev-login", app.url), {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: webOrigin },
    body: JSON.stringify({ username: "golden" }),
  });
  assert.ok(login.ok, `Fixture login returned ${login.status}`);
  const cookie = login.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
  const { rpc } = createTransport({
    baseUrl: app.url.origin,
    auth: { kind: "cookie" },
    fetch: (request) => {
      const withCookie = new Request(request);
      withCookie.headers.set("Cookie", cookie);
      return fetch(withCookie);
    },
  });
  const [workspace] = await rpc.workspaces.list({});
  assert.ok(workspace);
  const { runnerId, runnerToken } = await rpc.runners.register({
    workspaceId: workspace.id,
    name: "Golden runner",
  });
  await writeFile(
    join(home, "credentials"),
    JSON.stringify({ api_url: app.url.origin, runner_id: runnerId, runner_token: runnerToken }),
    { mode: 0o600 },
  );
  const link = Bun.spawn([binary, "link"], {
    cwd: repo,
    env,
    stdio: ["ignore", "inherit", "inherit"],
  });
  assert.equal(await link.exited, 0, "CLI could not link the fixture repository");
  daemon = Bun.spawn([binary, "daemon", "--executor", "mock"], {
    cwd: repo,
    env,
    stdio: ["ignore", "inherit", "inherit"],
  });
  const deadline = Date.now() + 20_000;
  while (
    !(await rpc.runners.list({ workspaceId: workspace.id })).some(
      (runner) => runner.id === runnerId && runner.online,
    )
  ) {
    assert.ok(Date.now() < deadline && daemon.exitCode === null, "Runner did not come online");
    await Bun.sleep(100);
  }
  const webDir = join(root, "apps/web");
  const requireFromWeb = createRequire(join(webDir, "package.json"));
  const vite = join(dirname(requireFromWeb.resolve("vite/package.json")), "bin/vite.js");
  web = Bun.spawn([process.execPath, vite, "--port", webPort], {
    cwd: webDir,
    env: {
      ...process.env,
      KIPIVO_WEB_API_TARGET: app.url.origin,
      KIPIVO_PUBLIC_URL: webOrigin,
      VITE_KIPIVO_DEV_LOGIN: "1",
    },
    stdio: ["ignore", "inherit", "inherit"],
  });
  await Promise.race([
    shutdown,
    web.exited.then((code) => {
      throw new Error(`Vite exited with ${code}`);
    }),
  ]);
} finally {
  await Promise.all([stopChild(web), stopChild(daemon)]);
  await app?.close();
  await db?.close();
  if (created) await admin.unsafe(`drop database "${dbName}" with (force)`);
  await admin.close();
}
