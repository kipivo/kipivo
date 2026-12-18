import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, resolve } from "node:path";
import { verifyWorker } from "./verify-pi";

const root = resolve(import.meta.dirname, "..");
const native = process.platform + "-" + process.arch;
// The npm distribution and the compiler inside it use different version labels.
const slimVersion = "1.4.5-canary.20261215.1+835db4a";
const slimRevision = "835db4a3fcb81f76d89aacc6e519953a22c5e296";
const compilerEnv = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  TMPDIR: tmpdir(),
  LANG: "en_US.UTF-8",
};

export function workerBuild(args: string[], host = native) {
  const slim = args.includes("--slim");
  const targets = args.filter((arg) => arg !== "--slim");
  const target = targets[0] ?? host;
  if (
    args.length !== targets.length + Number(slim) ||
    targets.length > 1 ||
    !/^(darwin|linux)-(arm64|x64)$/.test(target)
  )
    throw Error("Usage: bun run build:pi [--slim] [darwin-arm64|darwin-x64|linux-arm64|linux-x64]");
  if (slim && target !== host) throw Error("Slim AOT requires a native build on " + target);
  const platform = target.replace("-x64", "-amd64");
  const folder = resolve(root, "internal/piworker/assets", platform);
  const dir = slim
    ? resolve(root, "internal/piworker/build/slim", platform)
    : resolve(folder, "build");
  const flags = [
    ...(slim ? ["compile", "--trim"] : ["build", "--compile"]),
    "--minify",
    "--no-compile-autoload-dotenv",
    "--no-compile-autoload-bunfig",
  ];
  if (target !== host)
    flags.push("--target=" + readFileSync(resolve(folder, "target.txt"), "utf8").trim());
  return { slim, platform, dir, flags, output: resolve(dir, "worker") };
}

function slimCompiler(scratch: string) {
  let executable = process.env.KIPIVO_SLIM_BUN;
  if (!executable) {
    const pkg = "@oven/bun-" + native.replace("-arm64", "-aarch64");
    writeFileSync(
      resolve(scratch, "package.json"),
      JSON.stringify({
        name: "pi-slim-compiler",
        private: true,
        dependencies: { [pkg]: slimVersion },
      }),
    );
    execFileSync(
      process.execPath,
      ["--no-env-file", "install", "--cwd", scratch, "--ignore-scripts", "--no-save"],
      { cwd: root, stdio: "inherit" },
    );
    executable = resolve(scratch, "node_modules", pkg, "bin/bun");
  }
  if (!isAbsolute(executable)) throw Error("KIPIVO_SLIM_BUN must be an absolute path");
  const compiler = execFileSync(
    executable,
    ["--no-env-file", "--print", 'Bun.revision + " " + process.platform + "-" + process.arch'],
    { cwd: scratch, env: compilerEnv, encoding: "utf8" },
  ).trim();
  if (compiler !== slimRevision + " " + native)
    throw Error("Slim requires Bun " + slimRevision + " for " + native + ", got " + compiler);
  return executable;
}

export function buildWorker(args: string[]) {
  const plan = workerBuild(args);
  mkdirSync(plan.dir, { recursive: true });
  // Keep the executable basename stable for the macOS ad hoc signature.
  const stage = mkdtempSync(resolve(plan.dir, ".pi-"));
  const temp = resolve(stage, "worker");
  const compiler = plan.slim ? mkdtempSync(resolve(tmpdir(), "kipivo-compiler-")) : undefined;
  try {
    const bun = compiler ? slimCompiler(compiler) : process.execPath;
    execFileSync(
      bun,
      [
        "--no-env-file",
        ...plan.flags,
        resolve(root, "packages/pi-worker/src/pi-worker.ts"),
        "--outfile",
        temp,
      ],
      { cwd: root, stdio: "inherit", env: plan.slim ? compilerEnv : process.env },
    );
    if (plan.slim) {
      verifyWorker(temp);
    } else {
      const helpers = resolve(root, "apps/desktop/resources", plan.platform, "Helpers");
      mkdirSync(helpers, { recursive: true });
      const helper = resolve(stage, "pi-worker");
      copyFileSync(temp, helper);
      renameSync(helper, resolve(helpers, "pi-worker"));
    }
    renameSync(temp, plan.output);
    console.log(plan.slim ? "Slim (AOT + Trim)" : "Standard", plan.platform, plan.output);
    return plan;
  } finally {
    rmSync(stage, { recursive: true, force: true });
    if (compiler) rmSync(compiler, { recursive: true, force: true });
  }
}

if (import.meta.main) buildWorker(process.argv.slice(2));
