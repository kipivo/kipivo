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
