import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import pc from "picocolors";
import semver from "semver";
import { parse as parseToml } from "smol-toml";

const defaultRoot = path.resolve(import.meta.dirname, "../..");

function defaultExec(cmd: string, args: string[]) {
  const cargoBin = path.join(process.env.CARGO_HOME || path.join(homedir(), ".cargo"), "bin");
  const envPath = [cargoBin, process.env.PATH].filter(Boolean).join(path.delimiter);
  try {
    return execFileSync(cmd, args, {
      encoding: "utf8",
      env: { ...process.env, PATH: envPath },
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch {
    return null;
  }
}

type Exec = typeof defaultExec;
type Exists = (file: string) => boolean;
type Versions = ReturnType<typeof parseExpectedVersions>;
type Diagnostic = { name: string; status: "ok" | "fail" | "warn" | "info"; detail: string };

function setting(value: unknown, ...keys: string[]) {
  for (const key of keys) {
    if (!value || typeof value !== "object") return null;
    value = Reflect.get(value, key);
  }
  return typeof value === "string" ? value : null;
}

export function parseExpectedVersions(root: string) {
  const pkg: { engines?: { node?: string }; packageManager?: string } = JSON.parse(
    readFileSync(path.join(root, "package.json"), "utf8"),
  );
  const misePath = path.join(root, "mise.toml");
  const mise = existsSync(misePath) ? parseToml(readFileSync(misePath, "utf8")) : {};
  const goModPath = path.join(root, "go.mod");
  const goMod = existsSync(goModPath) ? readFileSync(goModPath, "utf8") : "";
  const cargoPath = path.join(root, "Cargo.toml");
  const cargo = existsSync(cargoPath) ? parseToml(readFileSync(cargoPath, "utf8")) : {};
  const miseNode = setting(mise.tools, "node");
  const miseBun = setting(mise.tools, "bun");
  const miseGo = setting(mise.tools, "go");
  const rustVersion = setting(cargo.workspace, "package", "rust-version");
  return {
    nodeEngine: pkg.engines?.node ?? "24.x",
    bun: pkg.packageManager?.replace(/^bun@/, "") ?? miseBun,
    miseNode,
    go: goMod.match(/^go\s+([0-9.]+)/m)?.[1] ?? miseGo,
    rust: rustVersion,
  };
}

function checkNode(exec: Exec, expected: Versions): Diagnostic {
  const nodeVersion = exec("node", ["--version"]);
  if (!nodeVersion) return { name: "node", status: "fail", detail: "not found on PATH" };
  const parsed = semver.coerce(nodeVersion);
  const actual = parsed?.version ?? nodeVersion.replace(/^v/, "");
  const ok = Boolean(parsed && semver.satisfies(parsed, expected.nodeEngine));
  return {
    name: "node",
    status: ok ? "ok" : "fail",
    detail: `${actual} (expected ${expected.nodeEngine}${expected.miseNode ? `, mise ${expected.miseNode}` : ""})`,
  };
}

function checkBun(exec: Exec, expected: Versions): Diagnostic {
  const version = exec("bun", ["--version"]);
  if (!version) {
    return {
      name: "bun",
      status: "fail",
      detail: "not found on PATH",
    };
  }
  const actual = semver.coerce(version);
  const required = semver.coerce(expected.bun);
  const outdated = Boolean(actual && required && semver.lt(actual, required));
  return {
    name: "bun",
    status: outdated ? "warn" : "ok",
    detail: `${version}${expected.bun ? ` (pinned ${expected.bun})` : ""}`,
  };
}

function checkGo(exec: Exec, expected: Versions): Diagnostic {
  const raw = exec("go", ["version"])?.match(/go([0-9.]+)/)?.[1] ?? null;
  const actual = semver.coerce(raw);
  const required = semver.coerce(expected.go);
  const outdated = Boolean(actual && required && semver.lt(actual, required));
  return {
    name: "go",
    status: !raw ? "fail" : outdated ? "warn" : "ok",
    detail: raw ? `${raw}${expected.go ? ` (go.mod ${expected.go})` : ""}` : "not found on PATH",
  };
}

function checkRust(exec: Exec, expected: Versions): Diagnostic {
  const cargo = exec("cargo", ["--version"]);
  const rustc = exec("rustc", ["--version"]);
  if (!cargo || !rustc) {
    return {
      name: "rust",
      status: "fail",
      detail: "cargo or rustc not found",
    };
  }
  const raw = rustc.match(/rustc\s+([0-9.]+)/)?.[1] ?? null;
  const actual = semver.coerce(raw);
  const required = semver.coerce(expected.rust);
  const outdated = Boolean(actual && required && semver.lt(actual, required));
  return {
    name: "rust",
    status: outdated ? "warn" : "ok",
    detail: `${rustc} / ${cargo}${expected.rust ? ` (msrv ${expected.rust})` : ""}`,
  };
}

function checkDocker(exec: Exec): Diagnostic {
  const version = exec("docker", ["--version"]);
  return {
    name: "docker",
    status: version ? "ok" : "warn",
    detail: version ?? "not found (optional unless running local Postgres via db:up)",
  };
}

function checkPlaywright(root: string, exists: Exists): Diagnostic {
  const cached = exists(path.join(root, ".cache/playwright"));
  return {
    name: "playwright",
    status: cached ? "ok" : "info",
    detail: cached
      ? "cached in .cache/playwright"
      : "not cached (run bun run cli browser install for E2E)",
  };
}

function checkDesktopRuntime(root: string, exists: Exists, platform: string): Diagnostic {
  const staged = exists(path.join(root, "apps/desktop/.cache/runtime"));
  return {
    name: "desktop-runtime",
    status: staged ? "ok" : "info",
    detail:
      platform === "linux"
        ? "Linux is CLI-only (desktop runtime not required)"
        : staged
          ? "staged in apps/desktop/.cache/runtime"
          : "not staged (run bun run --filter desktop prepare:host before bun run cli desktop dev-host)",
  };
}

export function collectDiagnostics({
  root = defaultRoot,
  exec = defaultExec,
  exists = existsSync,
  platform = process.platform,
  arch = process.arch,
} = {}) {
  const expected = parseExpectedVersions(root);
  const checks = [
    checkNode(exec, expected),
    checkBun(exec, expected),
    checkGo(exec, expected),
    checkRust(exec, expected),
    checkDocker(exec),
    checkPlaywright(root, exists),
    checkDesktopRuntime(root, exists, platform),
  ];
  return {
    platform: `${platform}-${arch}`,
    ok: checks.every((c) => c.status !== "fail"),
    checks,
  };
}

export function formatDiagnostics(
  report: ReturnType<typeof collectDiagnostics>,
  { color = pc.isColorSupported } = {},
) {
  const c = pc.createColors(color);
  const badges = {
    ok: c.green("[OK  ]"),
    warn: c.yellow("[WARN]"),
    fail: c.red("[FAIL]"),
    info: c.cyan("[INFO]"),
  };
  const lines = [c.bold(`Environment (${report.platform}):`)];
  for (const check of report.checks) {
    lines.push(`  ${badges[check.status]} ${check.name.padEnd(16)} ${check.detail}`);
  }
  return lines.join("\n");
}
