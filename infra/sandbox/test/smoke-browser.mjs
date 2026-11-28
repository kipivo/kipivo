import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { setTimeout } from "node:timers/promises";

const image = process.env.SANDBOX_DOCKER_IMAGE ?? "kipivo-sandbox:m9";
const name = `kipivo-browser-smoke-${randomUUID()}`;
const token = "kr_mock_browser_fixture_token";
const requests = [];
const server = createServer(async (request, response) => {
  if (request.method === "POST" && request.url === "/internal/sandbox/takeover") {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    requests.push({ auth: request.headers.authorization, body: Buffer.concat(chunks).toString() });
    response.writeHead(201).end();
  } else if (request.url === "/login") {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(`<!doctype html><form method="get" action="/done"><label>Fixture password
      <input type="password" autocomplete="current-password" autofocus></label>
      <button type="submit" disabled>Continue</button></form>
      <script>document.querySelector('input').addEventListener('input', (event) => {
        document.querySelector('button').disabled = event.target.value.length === 0;
      });</script>`);
  } else if (request.url?.startsWith("/done")) {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end("<!doctype html><h1>Fixture completed</h1>");
  } else {
    response.writeHead(503).end();
  }
});

function docker(args, data) {
  const result = spawnSync("docker", args, {
    input: data === undefined ? undefined : JSON.stringify(data),
    encoding: "utf8",
    timeout: 18_000,
    maxBuffer: 4 * 1024 * 1024,
  });
  if (result.status !== 0) {
    throw new Error(`Docker ${args[0]} failed: ${result.error?.message ?? result.stderr}`);
  }
  return result.stdout;
}

// Run Docker in a separate child while keeping the fixture HTTP server available.
const runClient = async (user, tool, op, extra) => {
  const { spawn } = await import("node:child_process");
  const client = spawn("docker", ["exec", "-i", "--user", user, name, tool], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  const exited = new Promise((resolve, reject) => {
    client.once("error", reject);
    client.once("exit", resolve);
    client.stdin.once("error", reject);
  });
  client.stdin.end(JSON.stringify({ op, ...extra }));
  const output = [];
  for await (const chunk of client.stdout) output.push(chunk);
  assert.equal(await exited, 0);
  return JSON.parse(Buffer.concat(output).toString());
};
const human = (op, extra) => runClient("0", "kipivo-browser-admin", op, extra);
const agent = (op, extra) => runClient("10001:10001", "kipivo-browser", op, extra);

async function until(action, predicate) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const result = await action();
    if (predicate(result)) return result;
    await setTimeout(150);
  }
  throw new Error("Browser did not reach the expected state");
}

try {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "0.0.0.0", resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = `http://host.docker.internal:${address.port}`;
  docker([
    "run",
    "--init",
    "--security-opt",
    "no-new-privileges",
    "--shm-size",
    "256m",
    "--name",
    name,
    "-e",
    "KIPIVO_SANDBOX_EXECUTOR=mock",
    ...(process.platform === "linux" ? ["--add-host", "host.docker.internal:host-gateway"] : []),
    "-d",
    image,
  ]);
  docker(["exec", "-i", "--user", "0", name, "kipivo-sandbox-configure"], {
    control_plane_url: origin,
    runner_id: "018f0000-0000-7000-8000-000000000001",
    runner_token: token,
  });

  assert.deepEqual(
    await until(
      () => human("status"),
      (result) => result.ok,
    ),
    { ok: true, result: { leaseActive: false } },
  );
  const start = await until(
    () => agent("observe"),
    (result) => result.ok,
  );
  assert.ok(start.result.image.startsWith("/9j/"));
  assert.deepEqual([start.result.width, start.result.height], [1280, 800]);
  assert.ok(start.result.token);
  const nav = (url, observation) => ({ token: observation, input: { type: "navigate", url } });
  assert.equal((await agent("act", nav(`${origin}/login`, start.result.token))).ok, true);
  await until(
    () => agent("observe"),
    (result) => result.result?.takeoverRequired === "login",
  );
  assert.deepEqual(requests, [{ auth: `Bearer ${token}`, body: '{"reason":"login"}' }]);

  const lease = { approvalId: randomUUID(), leaseId: randomUUID() };
  assert.ok((await human("observe")).result.image.startsWith("/9j/"));
  assert.ok((await human("claim", lease)).result.expiresAt);
  assert.deepEqual(await human("status"), { ok: true, result: { leaseActive: true } });
  assert.equal(
    (await human("claim", { ...lease, leaseId: randomUUID() })).error.code,
    "lease_busy",
  );
  assert.equal((await agent("observe")).error.code, "human_control");
  assert.equal(
    (await human("input", { ...lease, input: { type: "text", text: "fixture-only" } })).ok,
    true,
  );
  assert.equal((await human("input", { ...lease, input: { type: "key", key: "Enter" } })).ok, true);
  assert.equal((await human("release", lease)).ok, true);
  assert.deepEqual(await human("status"), { ok: true, result: { leaseActive: false } });
  assert.equal(
    (await agent("act", nav(`${origin}/done`, start.result.token))).error.code,
    "observation_required",
  );
  await until(
    () => agent("observe"),
    (result) => Boolean(result.result?.token),
  );

  docker([
    "exec",
    "--user",
    "10001:10001",
    name,
    "/bin/sh",
    "-ec",
    "test ! -r /var/lib/kipivo/runner/credentials && test ! -r /var/lib/kipivo/browser/profile && test ! -w /run/kipivo-browser/admin.sock",
  ]);
  const direct = docker([
    "exec",
    "--user",
    "10001:10001",
    name,
    "node",
    "-e",
    'require("node:net").connect("/run/kipivo-browser/admin.sock").on("connect", () => process.exit(1)).on("error", (error) => process.exit(error.code === "EACCES" ? 0 : 1))',
  ]);
  assert.equal(direct, "");
  console.log(
    "Docker browser smoke passed with Chromium, takeover callback, lease, and executor isolation",
  );
} finally {
  server.close();
  spawnSync("docker", ["rm", "-f", "-v", name], { stdio: "ignore", timeout: 18_000 });
}
