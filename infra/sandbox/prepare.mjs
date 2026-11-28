#!/usr/local/bin/node
import { spawn, execFile } from "node:child_process";
import { lstat, readdir, readFile } from "node:fs/promises";
import { stdin } from "node:process";
import { promisify } from "node:util";
import { invalidRequest, readJson, requestLimit } from "./browser-wire.mjs";
import {
  childEnv,
  executorHome,
  executorUid,
  idPattern,
  privateDirectory,
  privateWrite,
  readCredentials,
  requireRoot,
  runnerHome,
  workerEnv,
} from "./layout.mjs";

const exec = promisify(execFile);
const repos = `${executorHome}/repositories`;
const bindingDir = `${runnerHome}/bindings`;

async function bind(projectId, path, url, branch) {
  await privateDirectory(bindingDir);
  const binding = [
    `[projects.${projectId}]`,
    `local_path = ${JSON.stringify(path)}`,
    `repo_url = ${JSON.stringify(url)}`,
    `default_branch = ${JSON.stringify(branch)}`,
    "",
  ].join("\n");
  await privateWrite(`${bindingDir}/${projectId}`, binding);
  const projects = (await readdir(bindingDir)).filter((entry) => idPattern.test(entry)).sort();
  const bindings = await Promise.all(
    projects.map((entry) => readFile(`${bindingDir}/${entry}`, "utf8")),
  );
  await privateWrite(`${runnerHome}/config.toml`, bindings.join("\n"));
}

function allowedRemote(remote) {
  if (
    typeof remote !== "string" ||
    remote.length > 2000 ||
    /[\s\\]/.test(remote) ||
    Array.from(remote).some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
  ) {
    return false;
  }
  if (!remote.includes("://")) {
    return /^(?:[\w.-]+@)?[\w.-]+:[\w./~%+-]+$/.test(remote) && !remote.includes("::");
  }
  const url = new URL(remote);
  return (
    ["http:", "https:", "ssh:", "git:"].includes(url.protocol) &&
    url.hostname &&
    url.pathname.length > 1 &&
    !url.password &&
    (!url.username || url.protocol === "ssh:") &&
    !url.search &&
    !url.hash
  );
}

function worker(args, cwd = executorHome) {
  return exec("/usr/sbin/gosu", ["kipivo-executor", ...args], {
    env: workerEnv,
    cwd,
    encoding: "utf8",
    timeout: 90_000,
    killSignal: "SIGKILL",
    maxBuffer: 64 * 1024,
  });
}

function git(args, cwd) {
  return worker(
    [
      "/usr/bin/git",
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "protocol.file.allow=never",
      "-c",
      "protocol.ext.allow=never",
      ...args,
    ],
    cwd,
  );
}

async function prepare() {
  const {
    runner_id: runnerId,
    project_id: projectId,
    repo_url: url,
    default_branch: branch,
  } = await readJson(stdin, requestLimit);
  if (
    typeof runnerId !== "string" ||
    typeof projectId !== "string" ||
    !idPattern.test(runnerId) ||
    !idPattern.test(projectId) ||
    !allowedRemote(url) ||
    typeof branch !== "string" ||
    branch.length > 250 ||
    !branch.length ||
    branch.startsWith("-") ||
    branch.includes("\0")
  ) {
    throw invalidRequest();
  }
  const credentials = await readCredentials();
  if (!credentials || credentials.runner_id !== runnerId)
    throw new Error("Runner identity mismatch");
  await git(["check-ref-format", "--branch", branch]);
  await worker(["/usr/bin/mkdir", "-p", repos]);
  const path = `${repos}/${projectId.toLowerCase()}`;
  let info;
  try {
    info = await lstat(path);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  if (info && (!info.isDirectory() || info.uid !== executorUid))
    throw new Error("Invalid checkout");
  if (!info) await git(["clone", "--single-branch", "--branch", branch, "--", url, path]);
  const remote = await git(["remote", "get-url", "origin"], path);
  if (remote.stdout.trim() !== url) throw new Error("Checkout remote mismatch");
  await bind(projectId, path, url, branch);
  process.stdout.write(`${path}\n`);
}

try {
  requireRoot();
  if (process.argv[2] === "locked") {
    await prepare();
  } else {
    const child = spawn(
      "/usr/bin/flock",
      ["-F", "-w", "20", `${runnerHome}/prepare.lock`, process.execPath, process.argv[1], "locked"],
      { env: childEnv, stdio: "inherit" },
    );
    process.exitCode = await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", (code) => resolve(code ?? 1));
    });
  }
} catch {
  console.error("Could not prepare the sandbox checkout");
  process.exitCode = 1;
}
