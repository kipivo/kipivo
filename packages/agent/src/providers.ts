import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, rename, unlink, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { validateModel, type ModelConfig } from "./config.js";

type Profile = ModelConfig & { id: string; name: string };

function record(input: unknown): input is Record<string, unknown> {
  return !!input && typeof input === "object" && !Array.isArray(input);
}

function parse(input: unknown, previous?: Profile) {
  if (!record(input)) throw new Error();
  const { model, name, baseUrl, contextWindow, apiKey } = input;
  if (
    typeof model !== "string" ||
    typeof name !== "string" ||
    !name.trim() ||
    name.length > 64 ||
    typeof baseUrl !== "string" ||
    baseUrl.length > 512 ||
    typeof contextWindow !== "number" ||
    (apiKey != null && typeof apiKey !== "string")
  )
    throw new Error();
  const endpoint = baseUrl.trim().replace(/\/+$/, "");
  // A changed destination must never inherit a saved credential.
  const key = apiKey?.trim() || (previous?.baseUrl === endpoint ? previous.apiKey : "");
  const config = { model: model.trim(), baseUrl: endpoint, contextWindow, apiKey: key };
  validateModel(config);
  return { name: name.trim(), ...config };
}

async function checked(path: string, file: boolean) {
  const info = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return;
    throw error;
  });
  if (!info) return false;
  if (file ? !info.isFile() || info.nlink !== 1 || info.size > 512 * 1024 : !info.isDirectory())
    throw new Error();
  if (process.geteuid && (info.uid !== process.geteuid() || info.mode & (file ? 0o077 : 0o022)))
    throw new Error();
  return true;
}

async function load(root: string): Promise<Profile[]> {
  if (!isAbsolute(root)) throw new Error();
  const path = join(root, "providers.json");
  if (!(await checked(root, false)) || !(await checked(path, true))) return [];
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const data: unknown = JSON.parse(await file.readFile("utf8"));
    if (!Array.isArray(data) || data.length > 32) throw new Error();
    return data.map((item: unknown) => {
      if (!record(item) || typeof item.id !== "string" || !/^[0-9a-f-]{36}$/.test(item.id))
        throw new Error();
      return { ...parse(item), id: item.id };
    });
  } finally {
    await file.close();
  }
}

export async function connectionFor(root: string, id: string) {
  const selected = (await load(root)).find((entry) => entry.id === id);
  if (!selected) throw new Error("Unknown provider");
  const { configure } = await import("./model.js");
  return configure(selected);
}

const staleLockMs = 10_000;
const lockDeadlineMs = 5_000;

async function ensureRoot(root: string) {
  if (await checked(root, false)) return;
  await mkdir(root, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error;
  });
  if (!(await checked(root, false))) throw new Error();
}

async function lockProviders(root: string) {
  await ensureRoot(root);
  const path = join(root, ".providers.lock");
  const create = async () => {
    try {
      await writeFile(path, "", { flag: "wx", mode: 0o600 });
      return () => unlink(path).catch(() => {});
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      return undefined;
    }
  };
  const deadline = Date.now() + lockDeadlineMs;
  let wait = 10;
  for (;;) {
    const lock = await create();
    if (lock) return lock;
    const info = await lstat(path).catch(() => undefined);
    if (info && !info.isFile()) throw new Error();
    if (info && Date.now() - info.mtimeMs > staleLockMs) {
      await unlink(path).catch(() => {});
      continue;
    }
    if (Date.now() > deadline) break;
    await delay(wait + Math.floor(Math.random() * wait));
    wait = Math.min(wait * 2, 80);
  }
  throw new Error("Providers store busy");
}

export async function settings(root: string, action: unknown) {
  if (!record(action)) throw new Error();
  if (action.type === "list") {
    const profiles = await load(root);
    return profiles.map(({ apiKey, ...profile }) => ({ ...profile, hasKey: !!apiKey }));
  }
  if (!isAbsolute(root)) throw new Error();
  const unlock = await lockProviders(root);
  try {
    let profiles = await load(root);
    const previous = profiles.find((entry) => entry.id === action.id);
    if (action.id != null && !previous) throw new Error();
    profiles = profiles.filter((entry) => entry !== previous);
    if (action.type === "save") {
      if (profiles.length >= 32) throw new Error();
      // Rotating the id also invalidates any cached selection after an edit.
      profiles.unshift({ id: randomUUID(), ...parse(action, previous) });
    } else if (action.type !== "remove" || !previous) throw new Error();
    const temporary = join(root, ".providers-" + randomUUID());
    await writeFile(temporary, JSON.stringify(profiles), { mode: 0o600, flag: "wx" });
    try {
      await rename(temporary, join(root, "providers.json"));
    } finally {
      await unlink(temporary).catch(() => {});
    }
    return profiles.map(({ apiKey, ...profile }) => ({ ...profile, hasKey: !!apiKey }));
  } finally {
    await unlock();
  }
}
