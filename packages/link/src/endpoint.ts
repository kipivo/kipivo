import { lstat, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";

export function location(profile: string) {
  if (!isAbsolute(profile)) throw new Error("Expected an absolute profile");
  const dir = join(profile, "tasks-v1");
  return { dir, marker: join(dir, "endpoint") };
}

async function directory(path: string, create: boolean, privateDir: boolean) {
  if (create) {
    await mkdir(path, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    });
  }
  const info = await lstat(path);
  if (
    !info.isDirectory() ||
    (process.geteuid &&
      (info.uid !== process.geteuid() || info.mode & (privateDir ? 0o077 : 0o022)))
  )
    throw new Error("Unsafe task directory");
}

export async function prepareDirectory(profile: string) {
  const { dir } = location(profile);
  await directory(profile, true, false);
  await directory(dir, true, true);
  return dir;
}

// Elect a launcher before spawning Node. The database lock still decides which
// host owns the queue. Release abandoned reservations after the startup deadline.
export const startupMs = 30_000;
export async function reserveLaunch(profile: string) {
  const path = join(await prepareDirectory(profile), "starting");
  try {
    await writeFile(path, "", { flag: "wx", mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    const info = await lstat(path).catch(missing);
    if (info?.isFile() && Date.now() - info.mtimeMs > startupMs) await unlink(path).catch(missing);
    return;
  }
  return () => unlink(path).catch(missing);
}

function missing(error: NodeJS.ErrnoException) {
  if (error.code !== "ENOENT") throw error;
}

export async function readKey(profile: string) {
  try {
    const { dir, marker } = location(profile);
    await directory(profile, false, false);
    await directory(dir, false, true);
    const stat = await lstat(marker);
    if (
      !stat.isFile() ||
      stat.size !== 64 ||
      stat.nlink !== 1 ||
      (process.geteuid && (stat.uid !== process.geteuid() || stat.mode & 0o077))
    )
      throw new Error("Invalid task endpoint");
    const key = await readFile(marker, "utf8");
    if (!/^[0-9a-f]{64}$/.test(key)) throw new Error("Invalid task endpoint");
    return key;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
}

export function socketName(profile: string, key: string) {
  if (process.platform === "win32") return "\\\\.\\pipe\\kipivo-" + key.slice(0, 16);
  const path = join(location(profile).dir, "ipc");
  if (Buffer.byteLength(path) > 103) throw new Error("Task socket path is too long");
  return path;
}
