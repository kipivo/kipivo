#!/usr/bin/env node
// Linux host installer + supervisor. The relay reuses the CLI's Noise IK,
// peer pinning and scoped RPC allowlist. No daemon socket is exposed publicly.
import { checkHost, reportHost } from "./bot-host-check.mjs";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID, createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

const entry = fileURLToPath(import.meta.url);
const repo = path.resolve(path.dirname(entry), "../..");
const cli = path.join(repo, "apps/cli/dist/index.js");
const runner = path.join(repo, "target/release/kipivod");
const fail = (message) => {
  throw new Error(message);
};
const ensure = (ok, message) => {
  if (!ok) fail(message);
};
const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const save = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = file + "." + randomUUID();
  fs.writeFileSync(tmp, typeof value === "string" ? value : JSON.stringify(value) + "\n", {
    flag: "wx",
    mode: 0o600,
  });
  fs.renameSync(tmp, file);
};
const ownerFile = (base) => path.join(base, "hosting", "owner.json");
const configFile = (base, id) => path.join(base, "users", id, "hosting", "service.json");
const healthFile = (base, id) => path.join(base, "users", id, "hosting", "health.json");
const unitName = (base) =>
  "kipivo-host-" + createHash("sha256").update(base).digest("hex").slice(0, 16) + ".service";
const quote = (value) => {
  ensure(
    path.isAbsolute(value) && !/[\\\r\n"%$\0]/.test(value),
    "Use absolute service paths without quoting or substitution characters",
  );
  return '"' + value + '"';
};

export function limits(input) {
  function number(name, initial, min, max) {
    const n = Number(input[name] ?? initial);
    ensure(Number.isInteger(n) && n >= min && n <= max, "Invalid quota for " + name);
    return n;
  }
  return {
    cpu: number("cpu", 200, 10, 6400),
    memory: number("memory", 2048, 512, 65536),
    tasks: number("tasks", 256, 64, 4096),
    concurrency: number("concurrency", 2, 1, 64),
  };
}

export function unit(base, quota) {
  const q = limits(quota);
  return [
    "[Unit]",
    "Description=Kipivo private Bot host",
    "After=network-online.target",
    "StartLimitIntervalSec=120",
    "StartLimitBurst=5",
    "",
    "[Service]",
    "Type=simple",
    "ExecStart=" +
      quote(process.execPath) +
      " " +
      quote(entry) +
      " supervise --state-dir " +
      quote(base),
    "UMask=0077",
    "NoNewPrivileges=yes",
    "Restart=on-failure",
    "RestartSec=10s",
    "RestartPreventExitStatus=78",
    "TimeoutStopSec=25s",
    "KillMode=mixed",
    "CPUQuota=" + q.cpu + "%",
    "MemoryMax=" + q.memory + "M",
    "TasksMax=" + q.tasks,
    "LimitCORE=0",
    "",
    "[Install]",
    "WantedBy=default.target",
    "",
  ].join("\n");
}

export function grant(options) {
  const result = {
    workspace: options.workspace,
    peerId: options["peer-id"],
    peerKey: options["peer-pubkey"],
  };
  for (const id of [result.workspace, result.peerId]) {
    ensure(
      typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/.test(id),
      "Invalid workspace or device id",
    );
  }
  ensure(
    typeof result.peerKey === "string" &&
      /^[A-Za-z0-9+/]{43}=$/.test(result.peerKey) &&
      Buffer.from(result.peerKey, "base64").toString("base64") === result.peerKey,
    "Expected a 32-byte X25519 public key",
  );
  result.permissions = ["allow-source", "allow-run", "allow-approval"].filter(
    (key) => options[key] === true,
  );
  return result;
}

function publishArgs(g) {
  const validated = grant({
    workspace: g.workspace,
    "peer-id": g.peerId,
    "peer-pubkey": g.peerKey,
    ...Object.fromEntries(g.permissions.map((id) => [id, true])),
  });
  return [
    "host",
    "publish",
    "--workspace",
    validated.workspace,
    "--peer-id",
    validated.peerId,
    "--peer-pubkey",
    validated.peerKey,
    ...validated.permissions.map((p) => "--" + p),
  ];
}

export function account(base) {
  try {
    const id = read(path.join(base, "active-user.json"));
    if (typeof id !== "string" || !/^[a-f0-9]{64}$/.test(id)) return;
    const auth = read(path.join(base, "users", id, "auth.json"));
    if (
      typeof auth.user?.id === "string" &&
      typeof auth.accessToken === "string" &&
      auth.accessToken.trim() &&
      Date.parse(auth.expiresAt) > Date.now() &&
      createHash("sha256").update(auth.user.id).digest("hex") === id
    )
      return id;
  } catch {
    /* No valid active account. */
  }
}

function pinned(base) {
  const owner = account(base);
  ensure(owner && read(ownerFile(base)) === owner, "Sign in as the configured host account");
  const config = read(configFile(base, owner));
  ensure(
    config.account && config.account === account(base),
    "Sign in as the configured host account",
  );
  return config;
}

function start(command, base, args, concurrency, owner, online) {
  const child = spawn(process.execPath, [command, ...args, "--state-dir", base, "--json"], {
    env: {
      ...process.env,
      KIPIVO_HOST_PROFILE: owner,
      KIPIVO_RUNNER_CONCURRENCY_LIMIT: String(concurrency),
    },
    stdio: ["ignore", "pipe", "ignore"],
  });
  const reader = createInterface({ input: child.stdout, crlfDelay: Infinity });
  reader.on("line", (line) => {
    try {
      if (["online", "listening"].includes(JSON.parse(line).status)) online();
    } catch {
      /* Never forward arbitrary output to journald. */
    }
  });
  child.on("error", () => {});
  return child;
}

const alive = (child) => child?.pid && child.exitCode === null && child.signalCode === null;
async function stop(child) {
  if (!alive(child)) return;
  child.kill("SIGTERM");
  for (let n = 0; n < 50 && alive(child); n++) await delay(100);
  if (alive(child)) child.kill("SIGKILL");
}

export async function supervise(base, signal, command = cli) {
  let config;
  try {
    config = pinned(base);
  } catch {
    return 78;
  }
  const { concurrency } = limits(config);
  let stopped = false,
    ready = false,
    published = false,
    relay,
    lastGrant,
    nextRelay = 0;
  const health = (core, link) =>
    save(healthFile(base, config.account), { core, link, pid: process.pid, updatedAt: Date.now() });
  const core = start(
    command,
    base,
    ["serve", "--runner-bin", runner],
    concurrency,
    config.account,
    () => {
      ready = true;
    },
  );
  const deadline = Date.now() + 45000;
  let lastHealth = 0;
  try {
    while (!signal.aborted) {
      if (!alive(core) || (!ready && Date.now() > deadline)) return 1;
      if (config.account !== account(base)) return 78;
      let current;
      try {
        current = pinned(base);
      } catch {
        return 78;
      }
      if (current.account !== config.account) return 78;
      const changed = lastGrant !== JSON.stringify(current.grant);
      if (changed) {
        await stop(relay);
        relay = undefined;
        nextRelay = 0;
        published = false;
        lastGrant = JSON.stringify(current.grant);
      }
      if (ready && current.grant && !alive(relay) && Date.now() >= nextRelay) {
        ensure(config.account === account(base), "Account changed");
        published = false;
        relay = start(
          command,
          base,
          publishArgs(current.grant),
          concurrency,
          config.account,
          () => {
            published = true;
          },
        );
        nextRelay = Date.now() + 15000;
      }
      if (changed || Date.now() > lastHealth + 2000) {
        health(
          ready ? "online" : "starting",
          !current.grant ? "private" : alive(relay) && published ? "published" : "connecting",
        );
        lastHealth = Date.now();
      }
      await delay(500);
    }
    stopped = true;
    return 0;
  } finally {
    await stop(relay);
    await stop(core);
    health(stopped ? "stopped" : "offline", "private");
  }
}

function run(bin, args, options = {}) {
  const result = spawnSync(bin, args, { stdio: "inherit", cwd: repo, ...options });
  ensure(result.status === 0, "Failed to run " + path.basename(bin));
}

export async function main(args) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: Object.fromEntries([
      ...[
        "state-dir",
        "cpu",
        "memory",
        "tasks",
        "concurrency",
        "workspace",
        "peer-id",
        "peer-pubkey",
      ].map((k) => [k, { type: "string" }]),
      ...[
        "allow-source",
        "allow-run",
        "allow-approval",
        "confirm",
        "skip-build",
        "login",
        "linger",
        "dry-run",
        "json",
        "require-model",
      ].map((k) => [k, { type: "boolean" }]),
    ]),
  });
  const [action] = positionals;
  ensure(positionals.length === 1, "Choose a host operation");
  const base = path.resolve(
    values["state-dir"] ?? process.env.KIPIVO_STATE_DIR ?? path.join(os.homedir(), ".kipivo"),
  );
  const service = unitName(base);
  const system = (...args) => run("systemctl", ["--user", ...args]);
  if (action === "deploy" && values["dry-run"]) {
    process.stdout.write(unit(base, values));
    return;
  }
  async function inspect(verify, options = values) {
    let config;
    try {
      config = pinned(base);
    } catch {
      /* Report an unconfigured or mismatched account. */
    }
    return checkHost({
      base,
      service,
      repo,
      cli,
      runner,
      owner: account(base),
      config,
      quota: limits(verify && config ? config : options),
      values: options,
      verify,
    });
  }
  if (action === "doctor" || action === "verify") {
    const result = await inspect(action === "verify");
    reportHost(result, values.json);
    if (!result.ok) process.exitCode = 1;
    return;
  }
  ensure(
    process.platform === "linux" && process.getuid() !== 0,
    "Run on Linux under a dedicated unprivileged user",
  );
  ensure(Number(process.versions.node.split(".")[0]) >= 24, "Use Node.js 24 or newer");
  if (action === "supervise") {
    const abort = new AbortController();
    for (const name of ["SIGTERM", "SIGINT"]) process.once(name, () => abort.abort());
    process.exitCode = await supervise(base, abort.signal);
    return;
  }
  if (action === "deploy") {
    const content = unit(base, values);
    const checkReady = async (opts) => {
      const result = await inspect(false, opts);
      if (!result.ok) {
        reportHost(result, values.json);
        fail("Host preflight failed. Resolve each error before deploying.");
      }
    };
    await checkReady(values);
    if (!values["skip-build"]) {
      run("pnpm", ["install", "--frozen-lockfile"]);
      run("pnpm", ["exec", "turbo", "run", "build", "--filter=cli..."]);
      run("cargo", ["build", "--locked", "--release", "--bin", "kipivod"]);
    }
    fs.accessSync(cli, fs.constants.R_OK);
    fs.accessSync(runner, fs.constants.X_OK);
    if (values.login)
      run(process.execPath, [cli, "auth", "login", "--no-browser", "--state-dir", base]);
    if (!values["skip-build"] || values.login)
      await checkReady({ ...values, "skip-build": true, login: false });
    const owner = account(base);
    ensure(owner, "Use deploy --login or sign in with kipivo auth login first");
    const existing = fs.existsSync(ownerFile(base)) ? pinned(base) : {};
    ensure(!existing.account || existing.account === owner, "Account changed");
    save(configFile(base, owner), { ...existing, account: owner, ...limits(values) });
    save(ownerFile(base), JSON.stringify(owner));
    save(
      path.join(
        process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), ".config"),
        "systemd",
        "user",
        service,
      ),
      content,
    );
    if (values.linger) run("loginctl", ["enable-linger", os.userInfo().username]);
    system("daemon-reload");
    system("enable", service);
    const requested = Date.now();
    system("restart", service);
    for (let n = 0; n < 120; n++) {
      await delay(500);
      if (!fs.existsSync(healthFile(base, owner))) continue;
      const { updatedAt, core, link } = read(healthFile(base, owner));
      if (updatedAt >= requested && core === "online") {
        console.log(JSON.stringify({ service, core, link }));
        return;
      }
    }
    fail("Core did not become ready. Check systemctl --user status " + service);
  }
  if (action === "stop") {
    system("disable", "--now", service);
    return;
  }
  const config = pinned(base);
  const owner = config.account;
  if (action === "status") {
    system(
      "show",
      service,
      "--property=ActiveState,SubState,MemoryCurrent,TasksCurrent,CPUUsageNSec",
    );
    if (fs.existsSync(healthFile(base, owner))) {
      const { core, link, updatedAt } = read(healthFile(base, owner));
      console.log(JSON.stringify({ core, link, stale: Date.now() - updatedAt > 10000 }));
    }
    return;
  }
  if (action === "identity") {
    run(process.execPath, [cli, "host", "identity", "--state-dir", base, "--json"]);
    return;
  }
  if (action === "start") {
    system("enable", "--now", service);
    return;
  }
  if (action === "restart") {
    system("restart", service);
    return;
  }
  if (action === "publish" || action === "unpublish") {
    if (action === "publish") {
      ensure(values.confirm, "Verify the peer and pass --confirm");
      config.grant = grant(values);
    } else delete config.grant;
    save(configFile(base, owner), config);
    console.log(JSON.stringify({ configured: !!config.grant, service, verify: "status" }));
    return;
  }
  fail(
    "Expected doctor, verify, deploy, identity, publish, unpublish, status, stop, start or restart",
  );
}

if (import.meta.main ?? (process.argv[1] && path.resolve(process.argv[1]) === entry)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
