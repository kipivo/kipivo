#!/usr/local/bin/node
import { spawn } from "node:child_process";
import { setTimeout } from "node:timers/promises";
import { currentFlyLease } from "./fly-lease.mjs";
import {
  browserHome,
  browserUid,
  childEnv,
  credentialsFile,
  executorHome,
  executorUid,
  privateDirectory,
  privateWrite,
  readCredentials,
  requireRoot,
  runnerDirectory,
  runnerHome,
  workerEnv,
} from "./layout.mjs";

const shutdown = new AbortController();
const children = [];
const metered = process.env.KIPIVO_SANDBOX_METERED === "1";
const bootDeadline = Date.now() + 60_000;
let watchdog;
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => {
    shutdown.abort();
    for (const child of children) child.kill("SIGTERM");
  });
}

function start(program, args, env, cwd) {
  const child = spawn(program, args, { env, cwd, stdio: ["ignore", "inherit", "inherit"] });
  children.push(child);
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", resolve);
  });
}

async function run() {
  requireRoot();
  if (metered) {
    watchdog = setInterval(async () => {
      if (Date.now() < ((await currentFlyLease()) || bootDeadline)) return;
      shutdown.abort();
      process.exit(0);
    }, 500);
  }
  await runnerDirectory();
  await privateDirectory(executorHome, executorUid);
  await privateDirectory(browserHome, browserUid);
  const worktrees = `${executorHome}/.kipivo/worktrees`;
  const setup = await start(
    "/usr/sbin/gosu",
    ["kipivo-executor", "/usr/bin/mkdir", "-p", worktrees],
    workerEnv,
    executorHome,
  );
  if (setup !== 0) throw new Error("Could not initialize worktrees");
  const provisioned = await readCredentials("/run/kipivo-secrets/credentials");
  if (provisioned) {
    const previous = await readCredentials();
    if (previous && previous.runner_id !== provisioned.runner_id)
      throw new Error("Identity mismatch");
    await privateWrite(credentialsFile, JSON.stringify(provisioned));
  }
  while (!(await readCredentials()) || (metered && Date.now() >= (await currentFlyLease()))) {
    await setTimeout(100, undefined, { signal: shutdown.signal });
  }
  if (shutdown.signal.aborted) return;

  const executor = process.env.KIPIVO_SANDBOX_EXECUTOR ?? "acp";
  if (executor !== "mock" && executor !== "acp") throw new Error("Invalid executor");
  const mockHostHttp = executor === "mock" ? { KIPIVO_SANDBOX_ALLOW_HOST_HTTP: "1" } : {};
  const runnerEnv = {
    ...workerEnv,
    ...mockHostHttp,
    KIPIVO_HOME: runnerHome,
    KIPIVO_RUNNER_KIND: "sandbox",
    KIPIVO_EXECUTOR_UID: `${executorUid}`,
    KIPIVO_EXECUTOR_GID: `${executorUid}`,
    KIPIVO_EXECUTOR_HOME: executorHome,
    KIPIVO_WORKTREES: worktrees,
  };
  const runnerArgs = executor === "mock" ? ["daemon", "--executor", "mock"] : ["daemon"];
  const browser = start(
    "/usr/local/bin/node",
    ["/opt/kipivo-sandbox/browser-broker.mjs"],
    { ...childEnv, ...mockHostHttp },
    "/",
  );
  const runner = start("/usr/local/bin/kipivo", runnerArgs, runnerEnv, executorHome);
  const code = await Promise.race([browser, runner]);
  if (!shutdown.signal.aborted) process.exitCode = code || 1;
}

try {
  await run();
} catch {
  if (!shutdown.signal.aborted) {
    console.error("Could not start the sandbox");
    process.exitCode = 1;
  }
} finally {
  clearInterval(watchdog);
  for (const child of children) child.kill("SIGTERM");
}
