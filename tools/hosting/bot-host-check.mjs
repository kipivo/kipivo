import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
function optional(fn) {
  try {
    return fn();
  } catch {
    return undefined;
  }
}
// Never print command output, credentials, paths from discovery files or model endpoints.
function command(exe, args, options = {}) {
  const result = spawnSync(exe, args, {
    encoding: "utf8",
    input: "",
    timeout: 8_000,
    maxBuffer: 256 * 1024,
    killSignal: "SIGKILL",
    env: { ...process.env, COREPACK_ENABLE_NETWORK: "0" },
    ...options,
  });
  return result.status === 0 ? result.stdout.trim() : undefined;
}
function privateFile(file, socket = false) {
  const stat = optional(() => fs.lstatSync(file));
  return (
    stat &&
    (socket ? stat.isSocket() : stat.isFile()) &&
    stat.uid === process.getuid?.() &&
    (stat.mode & 0o077) === 0
  );
}
function runnerReady(runner, cap) {
  if (!optional(() => fs.statSync(runner).isFile())) return false;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kipivo-host-probe-"));
  try {
    const output = command(
      runner,
      ["--stdio", "--state-dir", dir, "--max-concurrency", String(cap)],
      {
        env: { PATH: process.env.PATH, KIPIVO_RUNNER_CONCURRENCY_LIMIT: String(cap) },
      },
    );
    const hello = JSON.parse(output.split("\n")[0]);
    return (
      hello.type === "runner.hello" &&
      Number.isInteger(hello.protocolVersion) &&
      hello.protocolVersion >= hello.minSupportedVersion &&
      hello.maxConcurrency === cap &&
      hello.capabilities.includes("bot_sandbox")
    );
  } catch {
    return false;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
export function quotasMatch(folder, quota) {
  return (
    optional(() => {
      const field = (name) => fs.readFileSync(path.join(folder, name), "utf8").trim();
      const [ceiling, period] = field("cpu.max").split(/\s+/).map(Number);
      return (
        period > 0 &&
        Math.abs((100 * ceiling) / period - quota.cpu) < 0.01 &&
        Number(field("memory.max")) === quota.memory * 1024 * 1024 &&
        Number(field("pids.max")) === quota.tasks
      );
    }) === true
  );
}
function query({ socketPath, token }, method) {
  return new Promise((resolve) => {
    const req = http.request(
      {
        socketPath,
        path: "/rpc/" + method,
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer " + token,
        },
      },
      (res) => {
        let body = "";
        res.on("data", (c) => {
          body += c;
          if (body.length > 256 * 1024) req.destroy();
        });
        res.on("end", () =>
          resolve(res.statusCode === 200 ? optional(() => JSON.parse(body).json) : undefined),
        );
        res.on("error", () => resolve());
      },
    );
    req.on("error", () => resolve());
    req.on("close", () => resolve());
    req.setTimeout(3000, () => req.destroy());
    req.end("{}");
  });
}

async function inspectCore(dir, group) {
  const file = path.join(dir, "run", "core.json");
  if (!privateFile(file)) return;
  const info = read(file);
  if (!privateFile(info.socketPath, true) || !info.token) return;
  const pids = fs.readFileSync(path.join(group, "cgroup.procs"), "utf8").split(/\s+/);
  if (!pids.includes(String(info.pid))) return;
  const [health, providers] = await Promise.all([
    query(info, "health"),
    query(info, "providers/list"),
  ]);
  return {
    online: health?.status === "ok" && health.runnerConnected === true,
    models: Array.isArray(providers) ? providers.filter((p) => p.hasApiKey === true).length : 0,
  };
}
export function providerCheck(dir) {
  const vault = path.join(dir, "secrets.vault.json");
  const file = path.join(dir, "providers.json");
  if (
    (fs.existsSync(vault) && !privateFile(vault)) ||
    (fs.existsSync(file) && fs.lstatSync(file).isSymbolicLink())
  )
    return "unsafe";
  try {
    const secrets = fs.existsSync(vault) ? read(vault) : {};
    if (!secrets || typeof secrets !== "object" || Array.isArray(secrets)) return "invalid";
    const keys = fs.existsSync(file)
      ? read(file).map((p) => p.secretKeyName)
      : ["provider.openai.api_key", "provider.anthropic.api_key"];
    return keys.some(
      (key) => typeof key === "string" && typeof secrets[key] === "string" && secrets[key].trim(),
    )
      ? "present"
      : "missing";
  } catch {
    return "invalid";
  }
}
export async function checkHost({
  base,
  service,
  repo,
  cli,
  runner,
  owner,
  config,
  quota,
  values,
  verify = false,
}) {
  const checks = [];
  const add = (name, ok, fix, warn = false) =>
    checks.push({ name, status: ok ? "ok" : warn ? "warning" : "error", ...(ok ? {} : { fix }) });
  const bundled = verify || values["skip-build"];
  const linux = process.platform === "linux" && process.getuid?.() !== 0;
  add("linux-user", linux, "Use a dedicated unprivileged Linux user.");
  add(
    "node-sqlite",
    Number(process.versions.node.split(".")[0]) >= 24 &&
      command(process.execPath, [
        "--input-type=module",
        "-e",
        'import {DatabaseSync} from "node:sqlite"; new DatabaseSync(":memory:").exec("CREATE VIRTUAL TABLE t USING fts5(body)")',
      ]) !== undefined,
    "Install Node.js 24 with node:sqlite and FTS5, then rerun doctor.",
  );
  add(
    "git",
    command("git", ["--version"])?.startsWith("git version"),
    "Install Git (Debian: sudo apt-get install git).",
  );
  if (!bundled) {
    const manager = optional(() => read(path.join(repo, "package.json")).packageManager);
    add(
      "pnpm",
      "pnpm@" + command("pnpm", ["--version"], { cwd: repo }) === manager,
      "Install the packageManager version in package.json and check pnpm --version.",
    );
    add(
      "rust",
      command("cargo", ["--version"])?.startsWith("cargo ") &&
        command("rustc", ["--version"])?.startsWith("rustc "),
      "Install Rust, a linker and Cargo. Check rustup show in the checkout.",
    );
  }
  const built =
    optional(() => fs.statSync(cli).isFile()) &&
    command(process.execPath, ["--input-type=module", "-e", 'await import("@kipivo/daemon")'], {
      cwd: path.dirname(cli),
    }) !== undefined;
  add(
    "cli",
    built,
    "Run pnpm install --frozen-lockfile and pnpm exec turbo run build --filter=cli... or deploy without --skip-build.",
    !bundled,
  );
  add(
    "runner",
    linux && runnerReady(runner, quota.concurrency),
    "Build the native runner with cargo build --locked --release --bin kipivod and verify executable permissions.",
    !bundled,
  );
  const user = process.getuid?.();
  add(
    "systemd-user",
    linux && !!command("systemctl", ["--user", "show", "-p", "Version", "--value"]),
    "Use a systemd login session. Install dbus-user-session on Debian, then log in again.",
  );
  const linger =
    linux && command("loginctl", ["show-user", String(user), "-p", "Linger", "--value"]) === "yes";
  add(
    "lingering",
    linger,
    'Run sudo loginctl enable-linger "$USER" or deploy --linger, then verify.',
    !verify,
  );
  const control =
    linux && command("systemctl", ["--user", "show", "-p", "ControlGroup", "--value"]);
  const delegated = optional(() =>
    fs
      .readFileSync(
        path.join(
          "/sys/fs/cgroup",
          control || `/user.slice/user-${user}.slice/user@${user}.service`,
          "cgroup.controllers",
        ),
        "utf8",
      )
      .trim()
      .split(/\s+/),
  );
  add(
    "cgroup-v2",
    ["cpu", "memory", "pids"].every((name) => delegated?.includes(name)),
    "Enable unified cgroup v2 and delegate cpu memory pids to user@.service. Check the user's cgroup.controllers.",
    verify,
  );
  add(
    "local-sandbox",
    linux &&
      command("bwrap", ["--ro-bind", "/", "/", "--unshare-net", "--", "/bin/true"]) !== undefined,
    "Install bubblewrap and enable unprivileged user namespaces for local execution, or configure a container.",
    true,
  );
  const disk = optional(() => fs.statfsSync(fs.existsSync(base) ? base : path.dirname(base)));
  add(
    "disk",
    disk && disk.bsize * disk.bavail >= (bundled ? 512 : 2048) * 1024 ** 2,
    "Free at least 512 MiB for runtime, 2 GiB for a source build.",
    true,
  );
  add(
    "memory",
    os.totalmem() >= quota.memory * 1024 ** 2,
    "Reduce --memory to fit host RAM or increase host capacity.",
    true,
  );
  const configured = fs.existsSync(path.join(base, "hosting", "owner.json"));
  add(
    "account",
    !!owner,
    "Sign in with node apps/cli/dist/index.js auth login --no-browser or deploy --login.",
    !verify && values.login,
  );
  add(
    "owner",
    (!configured && !verify) || !!config,
    "Use the original account and state directory. Deploy separately for a new account.",
    !owner && !verify && values.login,
  );
  const dir = owner && path.join(base, "users", owner);
  if (dir) {
    add(
      "auth-permissions",
      privateFile(path.join(dir, "auth.json")),
      "Use a private account directory and restrict auth.json to its owner (0600).",
    );
    const keys = providerCheck(dir);
    add(
      "vault",
      keys !== "unsafe" && keys !== "invalid",
      "Check providers.json and secrets.vault.json format and restrict the vault to its owner (0600).",
    );
    if (!verify)
      add(
        "model-key",
        keys === "present",
        "Configure a provider key for the selected account in Settings. Service environment keys are checked by verify.",
        !values["require-model"],
      );
  }
  const show =
    linux &&
    command("systemctl", [
      "--user",
      "show",
      service,
      "--property=ActiveState,MainPID,ControlGroup,UnitFileState",
    ]);
  const unit = Object.fromEntries(
    (show || "")
      .split("\n")
      .filter(Boolean)
      .map((line) => line.split("=")),
  );
  const live =
    unit.ActiveState === "active" && Number(unit.MainPID) > 0 && unit.UnitFileState === "enabled";
  add("user-service", live, `Deploy the host or run systemctl --user status ${service}.`, !verify);
  if (verify) {
    const health = dir && optional(() => read(path.join(dir, "hosting", "health.json")));
    const age = Date.now() - health?.updatedAt;
    add(
      "heartbeat",
      live &&
        health?.pid === Number(unit.MainPID) &&
        health.core === "online" &&
        age >= 0 &&
        age < 10000,
      "Run bot-host.mjs status and inspect the service before restarting.",
    );
    const group = unit.ControlGroup?.endsWith("/" + service)
      ? path.join("/sys/fs/cgroup", unit.ControlGroup)
      : undefined;
    add(
      "resource-limits",
      live && group && quotasMatch(group, quota),
      "Verify CPU, memory and tasks controller delegation, then redeploy the intended limits.",
    );
    const core =
      live && group && dir ? await inspectCore(dir, group).catch(() => undefined) : undefined;
    add(
      "core-runner",
      core?.online,
      "Verify private Core discovery and socket permissions, the service cgroup and the native Runner. Restart the host.",
    );
    add(
      "model-key",
      core?.models > 0,
      "Configure an available model key for the host account. This checks key presence only.",
      !values["require-model"],
    );
    if (config?.grant)
      add(
        "relay",
        health?.link === "published",
        "Check network access and the pinned device grant. Retry after publication.",
      );
  }
  return { service, ok: !checks.some((c) => c.status === "error"), checks };
}

export function reportHost(report, json) {
  if (json) console.log(JSON.stringify(report));
  else {
    console.log(report.service);
    for (const row of report.checks)
      console.log(`[${row.status}] ${row.name}${row.fix ? " · " + row.fix : ""}`);
  }
}
