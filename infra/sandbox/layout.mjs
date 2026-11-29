import { chmod, chown, mkdir, lstat, readFile, rename, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { BrowserError, invalidRequest } from "./browser-wire.mjs";

const root = "/var/lib/kipivo";
export const runnerHome = `${root}/runner`;
export const executorHome = `${root}/executor`;
export const browserHome = `${root}/browser`;
export const credentialsFile = `${runnerHome}/credentials`;
export const executorUid = 10001;
export const browserUid = 10002;
export const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const childEnv = { PATH: "/usr/local/bin:/usr/bin:/bin", LANG: "C.UTF-8" };
export const workerEnv = {
  ...childEnv,
  HOME: executorHome,
  USER: "kipivo-executor",
  LOGNAME: "kipivo-executor",
  GIT_TERMINAL_PROMPT: "0",
};

export function requireRoot() {
  if (process.getuid() !== 0) throw new BrowserError("forbidden", "Administrator required.");
}

export async function privateDirectory(path, uid = 0) {
  try {
    await mkdir(path, { mode: 0o700 });
    if (uid !== 0) await chown(path, uid, uid);
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  const info = await lstat(path);
  if (
    !info.isDirectory() ||
    info.uid !== uid ||
    info.gid !== uid ||
    (info.mode & 0o777) !== 0o700
  ) {
    throw new Error("Unexpected sandbox directory ownership or mode");
  }
}

// Permit only the executor group to traverse the runner home. Individual records and
// credentials remain owner-only. The runner grants group access solely to attachments.
export async function runnerDirectory() {
  await mkdir(runnerHome, { mode: 0o700 }).catch((error) => {
    if (error.code !== "EEXIST") throw error;
  });
  const info = await lstat(runnerHome);
  if (
    !info.isDirectory() ||
    info.uid !== 0 ||
    !(
      (info.gid === 0 && (info.mode & 0o777) === 0o700) ||
      (info.gid === executorUid && [0o700, 0o710].includes(info.mode & 0o777))
    )
  ) {
    throw new Error("Unexpected runner directory ownership or mode");
  }
  await chown(runnerHome, 0, executorUid);
  await chmod(runnerHome, 0o710);
}

export function registration(value) {
  const { control_plane_url: apiUrl, runner_id: runnerId, runner_token: token } = value;
  if (
    typeof runnerId !== "string" ||
    !idPattern.test(runnerId) ||
    typeof token !== "string" ||
    !/^[a-zA-Z0-9_.~-]{16,1024}$/.test(token) ||
    typeof apiUrl !== "string" ||
    apiUrl.length > 2000
  ) {
    throw invalidRequest();
  }
  const url = new URL(apiUrl);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw invalidRequest();
  }
  return { api_url: url.origin, runner_id: runnerId, runner_token: token };
}

export async function readCredentials(path = credentialsFile) {
  let info;
  try {
    info = await lstat(path);
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  if (!info.isFile() || info.uid !== 0 || (info.mode & 0o077) !== 0 || info.size > 8192) {
    throw new Error("Unexpected sandbox enrollment file ownership or mode");
  }
  const value = JSON.parse(await readFile(path, "utf8"));
  return registration({ ...value, control_plane_url: value.api_url ?? value.control_plane_url });
}

export async function privateWrite(path, data) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  await writeFile(temporary, data, { mode: 0o600, flag: "wx" });
  await rename(temporary, path);
}
