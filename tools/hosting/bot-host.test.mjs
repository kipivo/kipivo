import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { account, grant, limits, supervise, unit } from "./bot-host.mjs";

const peer = {
  "peer-id": "device_1",
  "peer-pubkey": Buffer.alloc(32, 1).toString("base64"),
  workspace: "ws_1",
};
test("host units quote absolute paths and enforce resource limits", () => {
  const spec = unit("/srv/kipivo user", { cpu: 100, memory: 1536, tasks: 128 });
  for (const item of [
    '--state-dir "/srv/kipivo user"',
    "CPUQuota=100%",
    "MemoryMax=1536M",
    "TasksMax=128",
    "UMask=0077",
    "RestartPreventExitStatus=78",
  ])
    assert.ok(spec.includes(item));
  assert.throws(() => unit("/srv/%u", {}));
  assert.throws(() => unit("/srv/a\nExecStart=/bad", {}));
  for (const invalid of [{ tasks: "0" }, { concurrency: 0 }, { cpu: "500%" }, { memory: -500 }])
    assert.throws(() => limits(invalid));
  assert.deepEqual(grant(peer).permissions, []);
  assert.deepEqual(grant({ ...peer, "allow-source": true }).permissions, ["allow-source"]);
  assert.throws(() => grant({ ...peer, "peer-id": "--allow-run" }));
  assert.throws(() => grant({ ...peer, "peer-pubkey": "not-a-key" }));
});
test(
  "supervisor binds the signed-in account and can revoke relay access without restarting Core",
  { timeout: 15000 },
  async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "kipivo-hosting-"));
    const id = createHash("sha256").update("account-a").digest("hex");
    const config = { account: id, concurrency: 1 };
    const write = (file, data) => {
      const full = path.join(root, file);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, JSON.stringify(data));
    };
    const cli = path.join(root, "cli.mjs");
    fs.writeFileSync(
      cli,
      [
        'import fs from "node:fs";',
        'const core=process.argv[2]==="serve";',
        'const log=new URL("record",import.meta.url);',
        'fs.appendFileSync(log,JSON.stringify({args:process.argv.slice(2),owner:process.env.KIPIVO_HOST_PROFILE,cap:process.env.KIPIVO_RUNNER_CONCURRENCY_LIMIT})+"\\n");',
        'process.on("SIGTERM",()=>{fs.appendFileSync(log,JSON.stringify({stop:core?"core":"relay"})+"\\n");process.exit(0)});',
        'console.log(JSON.stringify({status:core?"listening":"online"}));',
        "setInterval(()=>{},5000);",
      ].join("\n"),
    );
    const read = () =>
      fs.existsSync(path.join(root, "record"))
        ? fs
            .readFileSync(path.join(root, "record"), "utf8")
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line))
        : [];
    async function wait(n) {
      for (let i = 0; i < 80 && read().length < n; i++) await delay(50);
      assert.equal(read().length, n);
    }
    const abort = new AbortController();
    let running;
    t.after(async () => {
      abort.abort();
      await running;
      fs.rmSync(root, { recursive: true, force: true });
    });
    write("hosting/owner.json", id);
    write("users/" + id + "/hosting/service.json", config);
    assert.equal(await supervise(root, abort.signal, cli), 78);
    write("active-user.json", id);
    write("users/" + id + "/auth.json", {
      user: { id: "account-a" },
      accessToken: "fixture",
      expiresAt: new Date(Date.now() + 60000).toISOString(),
    });
    assert.equal(account(root), id);
    running = supervise(root, abort.signal, cli);
    await wait(1);
    assert.equal(read()[0].owner, id);
    assert.equal(read()[0].cap, "1");
    write("users/" + id + "/hosting/service.json", { ...config, grant: grant(peer) });
    await wait(2);
    assert.deepEqual(read()[1].args.slice(0, 2), ["host", "publish"]);
    assert.ok(!read()[1].args.includes("--allow-run"));
    write("users/" + id + "/hosting/service.json", config);
    await wait(3);
    assert.equal(read()[2].stop, "relay");
    write("active-user.json", "0".repeat(64));
    assert.equal(await running, 78);
    assert.equal(read()[3].stop, "core");
  },
);

test("host checks use real quota files, restrict vault permissions and never print secrets", async (t) => {
  const { providerCheck, quotasMatch, checkHost } = await import("./bot-host-check.mjs");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "host-doctor-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, "users", "fixture");
  fs.mkdirSync(dir, { recursive: true });
  const write = (file, data) => fs.writeFileSync(path.join(dir, file), data, { mode: 0o600 });
  write("cpu.max", "200000 100000");
  write("pids.max", "256");
  write("memory.max", String(2048 * 1024 ** 2));
  assert.equal(quotasMatch(dir, limits({})), true);
  assert.equal(quotasMatch(dir, limits({ cpu: 100 })), false);
  write("pids.max", "max");
  assert.equal(quotasMatch(dir, limits({})), false);
  assert.equal(providerCheck(dir), "missing");
  write("providers.json", JSON.stringify([{ secretKeyName: "test.provider" }]));
  write("secrets.vault.json", JSON.stringify({ "test.provider": "do-not-print-fixture" }));
  write("auth.json", "auth-not-for-display");
  if (process.platform !== "win32") {
    assert.equal(providerCheck(dir), "present");
    fs.chmodSync(path.join(dir, "secrets.vault.json"), 0o644);
    assert.equal(providerCheck(dir), "unsafe");
  }
  const result = await checkHost({
    base: root,
    service: "kipivo-fixture.service",
    repo: root,
    cli: path.join(root, "missing"),
    runner: path.join(root, "missing"),
    owner: "fixture",
    quota: limits({}),
    values: { "skip-build": true },
    verify: true,
  });
  assert.equal(result.ok, false);
  assert.ok(result.checks.some((c) => c.name === "core-runner" && c.status === "error"));
  assert.ok(result.checks.every((c) => c.status === "ok" || c.fix.length > 0));
  assert.doesNotMatch(JSON.stringify(result), /do-not-print|auth-not-for-display|test.provider/);
});

test("new host doctor reports a missing account as an error without creating state", async (t) => {
  const { spawnSync } = await import("node:child_process");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "host-dry-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const base = path.join(root, "fresh");
  const result = spawnSync(
    process.execPath,
    ["tools/hosting/bot-host.mjs", "doctor", "--state-dir", base, "--skip-build", "--json"],
    { encoding: "utf8" },
  );
  assert.equal(result.status, 1);
  const report = JSON.parse(result.stdout);
  assert.equal(report.checks.find((c) => c.name === "account").status, "error");
  assert.equal(fs.existsSync(base), false);
});
