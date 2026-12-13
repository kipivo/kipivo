import { isUtf8 } from "node:buffer";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { redactSecrets } from "@kipivo/core";
import type { Project } from "@kipivo/protocol/domain";
import { excludedSourcePath, localRevision, sourceExtensions } from "./bot-search.js";
import { folderIdentityFromStat as identity } from "../shared/folder-identity.js";

export { folderIdentity } from "../shared/folder-identity.js";

export type KnowledgeChunk = { path: string; line: number; revision: string; text: string };
type Candidate = Omit<KnowledgeChunk, "text"> & { textHash: string };
type Source = { path: string; revision: string; text: string; version?: BigIntStats };
type Budget = { bytes: number; truncated: boolean };
const MAX_FILES = 1500;
const MAX_BYTES = 4 * 1024 * 1024;
const MAX_FILE = 128 * 1024;
const MAX_CHUNKS = 1200;
const MAX_CHARS = 640;
const MAX_DEPTH = 9;
const COMMIT = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

function visible(file: string) {
  return (
    file.length > 0 &&
    file.length <= 1024 &&
    !/[\p{Cc}\\:\uFFFD]/u.test(file) &&
    !excludedSourcePath.test(file) &&
    file.split("/").every((part) => part && !part.startsWith(".")) &&
    redactSecrets(file) === file
  );
}
function allowed(file: string) {
  return (
    visible(file) &&
    file.split("/").length <= MAX_DEPTH &&
    sourceExtensions.includes(path.posix.extname(file).slice(1))
  );
}

function text(bytes: Buffer) {
  if (bytes.includes(0) || !isUtf8(bytes)) return;
  const raw = bytes.toString("utf8");
  // A private key may span many lines. Never slice it into searchable fragments.
  if (/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(raw)) return;
  return raw;
}

function clean(line: string) {
  return redactSecrets(line)
    .replace(
      /(\b[\w-]{0,128}(?:api[-_]?key|secret|token|password)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;}]+)/gi,
      "$1[REDACTED]",
    )
    .replace(/(https?:\/\/)[^\s/@:]+:[^\s/@]+@/gi, "$1[REDACTED]@");
}

// Bound the span to the source viewer's five lines of forward context. Redact
// whole lines before trimming or splitting, preserving original line numbers.
function* extract(source: Source, budget: Budget): Generator<KnowledgeChunk> {
  const lines = source.text.split(/\r?\n/);
  let block = "",
    start = 0;
  for (const [index, raw] of lines.entries()) {
    if (raw.length > 8192) {
      budget.truncated = true;
      continue;
    }
    const line = clean(raw).trim();
    if (!line) continue;
    if (block && (index + 1 - start >= 5 || block.length + 1 + line.length > MAX_CHARS)) {
      yield { path: source.path, line: start, revision: source.revision, text: block };
      block = "";
    }
    if (!block) start = index + 1;
    if (line.length > MAX_CHARS) budget.truncated = true;
    block += (block ? "\n" : "") + line.slice(0, MAX_CHARS).toWellFormed();
  }
  if (block) yield { path: source.path, line: start, revision: source.revision, text: block };
}

function sameFile(a: BigIntStats, b: BigIntStats) {
  return (
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.size === b.size &&
    a.mtimeNs === b.mtimeNs &&
    a.ctimeNs === b.ctimeNs &&
    a.nlink === b.nlink
  );
}

async function gitMetadata(dir: string) {
  try {
    return await fs.lstat(path.join(dir, ".git"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return undefined;
  }
}

async function checkRoot(project: Project) {
  const root = project.rootPath;
  if (
    !path.isAbsolute(root) ||
    root === path.parse(root).root ||
    root === os.homedir() ||
    (await fs.realpath(root)) !== root
  )
    throw new Error("BOT_FOLDER_INVALID");
  const stat = await fs.lstat(root, { bigint: true });
  const git = await gitMetadata(root);
  if (!stat.isDirectory() || (project.kind === "git" ? !git?.isDirectory() : git !== undefined))
    throw new Error("BOT_FOLDER_INVALID");
  return stat;
}

// A nested repository is a separate grant. Do not index its uncommitted files
// through a plain directory, even when checking a previously indexed path.
async function plainDirectory(root: string, dir: string, device: bigint) {
  const absolute = path.join(root, dir);
  if ((await fs.realpath(absolute)) !== absolute) return false;
  const stat = await fs.lstat(absolute, { bigint: true });
  return stat.isDirectory() && stat.dev === device && !(await gitMetadata(absolute));
}

async function paths(root: string, device: bigint, budget: Budget) {
  const queue = [""];
  const files: string[] = [];
  let remaining = MAX_FILES;
  while (queue.length) {
    const dir = queue.shift()!;
    if (!(await plainDirectory(root, dir, device))) continue;
    const entries = await fs.opendir(path.join(root, dir));
    for await (const item of entries) {
      if (remaining-- <= 0) {
        budget.truncated = true;
        return files.sort();
      }
      const file = dir ? dir + "/" + item.name : item.name;
      if (!visible(file) || item.isSymbolicLink()) continue;
      if (item.isDirectory()) {
        if (file.split("/").length < MAX_DEPTH) queue.push(file);
        else budget.truncated = true;
      } else if (item.isFile() && allowed(file)) files.push(file);
    }
  }
  return files.sort();
}

async function localFile(
  root: string,
  { file, device, budget }: { file: string; device: bigint; budget: Budget },
) {
  const full = path.join(root, file);
  if ((await fs.realpath(full)) !== full) return;
  const initial = await fs.lstat(full, { bigint: true });
  if (!initial.isFile() || initial.nlink !== 1n || initial.dev !== device) return;
  if (initial.size > Math.min(MAX_FILE, budget.bytes)) {
    budget.truncated = true;
    return;
  }
  const handle = await fs.open(
    full,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    if (
      !sameFile(initial, await handle.stat({ bigint: true })) ||
      (await fs.realpath(full)) !== full
    )
      return;
    const bytes = Buffer.alloc(Number(initial.size));
    budget.bytes -= bytes.length;
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    if (bytesRead !== bytes.length || !sameFile(initial, await handle.stat({ bigint: true })))
      return;
    const raw = text(bytes);
    if (raw) return { path: file, revision: localRevision(bytes), text: raw, version: initial };
  } finally {
    await handle.close();
  }
}

async function localSources(
  root: string,
  { device, budget, wanted }: { device: bigint; budget: Budget; wanted?: Set<string> },
) {
  const files = wanted ?? (await paths(root, device, budget));
  const sources: Source[] = [];
  for (const file of files) {
    try {
      if (wanted) {
        const parts = file.split("/");
        let inside = true;
        for (let i = 1; i < parts.length; i++) {
          if (!(await plainDirectory(root, parts.slice(0, i).join("/"), device))) {
            inside = false;
            break;
          }
        }
        if (!inside) continue;
      }
      const source = await localFile(root, { file, device, budget });
      if (source) sources.push(source);
    } catch {
      budget.truncated = true;
    }
  }
  // A file seen near the start of a scan may have been edited or removed later.
  const stable: Source[] = [];
  for (const source of sources) {
    const full = path.join(root, source.path);
    try {
      if (
        (await fs.realpath(full)) === full &&
        sameFile(source.version!, await fs.lstat(full, { bigint: true }))
      ) {
        stable.push(source);
        continue;
      }
    } catch {
      /* Gone or no longer accessible. */
    }
    budget.truncated = true;
  }
  const revision = "local:" + sha256(JSON.stringify(stable.map((s) => [s.path, s.revision])));
  return { revision, sources: stable };
}

function git(
  root: string,
  { args, budget, input }: { args: string[]; budget: Budget; input?: string },
) {
  return new Promise<Buffer>((resolve, reject) => {
    const child = execFile(
      "git",
      ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=" + os.devNull, ...args],
      {
        cwd: root,
        timeout: 5000,
        killSignal: "SIGKILL",
        encoding: "buffer",
        maxBuffer: input ? MAX_BYTES + MAX_FILES * 96 : 2 * 1024 * 1024,
        env: {
          PATH: process.env.PATH,
          GIT_DIR: path.join(root, ".git"),
          GIT_WORK_TREE: root,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: os.devNull,
          GIT_NO_LAZY_FETCH: "1",
          GIT_ALLOW_PROTOCOL: "",
          GIT_TERMINAL_PROMPT: "0",
          GIT_NO_REPLACE_OBJECTS: "1",
          GIT_LITERAL_PATHSPECS: "1",
        },
      },
      (err, stdout) => {
        if (!err) return resolve(stdout);
        // ls-tree is NUL-delimited. A bounded prefix is safe after throwing away
        // the last, potentially incomplete, record. Never use a partial blob.
        if (args[0] === "ls-tree" && err.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
          budget.truncated = true;
          return resolve(stdout.subarray(0, stdout.lastIndexOf(0) + 1));
        }
        reject(new Error("BOT_SEARCH_FAILED"));
      },
    );
    child.stdin?.on("error", () => reject(new Error("BOT_SEARCH_FAILED")));
    child.stdin?.end(input);
  });
}

export async function knowledgeHead(project: Project, expected: string) {
  if (identity(await checkRoot(project)) !== expected) throw new Error("BOT_FOLDER_INVALID");
  return gitHead(project.rootPath, { bytes: 0, truncated: false });
}

async function gitHead(root: string, budget: Budget) {
  const revision = (await git(root, { args: ["rev-parse", "--verify", "HEAD^{commit}"], budget }))
    .toString()
    .trim();
  if (!COMMIT.test(revision)) throw new Error("BOT_SEARCH_FAILED");
  return revision;
}
async function gitSources(root: string, budget: Budget, wanted?: Set<string>) {
  const revision = await gitHead(root, budget);
  // On lookup, limit ls-tree to the exact candidate paths when the argument
  // vector fits comfortably on all supported systems. Disable Git pathspec magic.
  const names = wanted && Buffer.byteLength([...wanted].join("\0")) < 16 * 1024 ? [...wanted] : [];
  const tree = await git(root, {
    args: ["ls-tree", "-r", "-l", "-z", "--full-tree", revision, "--", ...names],
    budget,
  });
  const files: { path: string; id: string; size: number }[] = [];
  let remaining = MAX_FILES;
  for (const entry of tree.toString("utf8").split("\0")) {
    if (!entry) continue;
    if (remaining-- <= 0) {
      budget.truncated = true;
      break;
    }
    // Never read symlinks, submodules, worktree changes, Git filters or textconv.
    const match = /^100(?:644|755) blob ([0-9a-f]+) +(\d+)\t(.+)$/u.exec(entry);
    if (!match) continue;
    const id = match[1]!,
      size = Number(match[2]),
      file = match[3]!;
    if (!allowed(file) || !COMMIT.test(id) || (wanted && !wanted.has(file))) continue;
    if (size > Math.min(MAX_FILE, budget.bytes)) {
      budget.truncated = true;
      continue;
    }
    budget.bytes -= size;
    files.push({ path: file, id, size });
  }
  const sources: Source[] = [];
  if (files.length) {
    const blobs = await git(root, {
      args: ["cat-file", "--batch"],
      budget,
      input: files.map((f) => f.id + "\n").join(""),
    });
    let offset = 0;
    for (const file of files) {
      const header = Buffer.from(file.id + " blob " + file.size + "\n");
      const start = offset + header.length;
      const end = start + file.size;
      if (!blobs.subarray(offset, start).equals(header) || blobs[end] !== 10)
        throw new Error("BOT_SEARCH_FAILED");
      const raw = text(blobs.subarray(start, end));
      if (raw) sources.push({ path: file.path, revision, text: raw });
      offset = end + 1;
    }
  }
  if ((await gitHead(root, budget)) !== revision) throw new Error("BOT_SOURCE_CHANGED");
  return { revision, sources };
}

async function readProject(
  project: Project,
  { budget, wanted, expected }: { budget: Budget; wanted?: Set<string>; expected?: string },
) {
  const root = await checkRoot(project);
  if (expected && expected !== identity(root)) throw new Error("BOT_FOLDER_INVALID");
  const result =
    project.kind === "git"
      ? await gitSources(project.rootPath, budget, wanted)
      : await localSources(project.rootPath, { device: root.dev, budget, wanted });
  const after = await checkRoot(project);
  if (root.dev !== after.dev || root.ino !== after.ino) throw new Error("BOT_SOURCE_CHANGED");
  return result;
}

// A file trigger is explicit consent for one working-tree path, including in a
// Git checkout. Only the digest survives. Reject links and nested repositories.
export function validWatchedFile(file: string) {
  return allowed(file) && !path.isAbsolute(file);
}
export async function watchedFileRevision(project: Project, file: string, expected: string) {
  if (!validWatchedFile(file)) throw new Error("BOT_FOLDER_INVALID");
  const root = await checkRoot(project);
  if (identity(root) !== expected) throw new Error("BOT_FOLDER_INVALID");
  const parts = file.split("/");
  for (let i = 1; i < parts.length; i++) {
    if (!(await plainDirectory(project.rootPath, parts.slice(0, i).join("/"), root.dev)))
      throw new Error("BOT_FOLDER_INVALID");
  }
  let revision: string;
  // A missing leaf is a valid state. Missing parents and unstable reads are not.
  try {
    await fs.lstat(path.join(project.rootPath, file));
    revision = "present";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    revision = "missing";
  }
  if (revision === "present") {
    const source = await localFile(project.rootPath, {
      file,
      device: root.dev,
      budget: {
        bytes: MAX_FILE,
        truncated: false,
      },
    });
    if (!source) throw new Error("BOT_SOURCE_INVALID");
    revision = source.revision;
  }
  if (identity(await checkRoot(project)) !== expected) throw new Error("BOT_FOLDER_INVALID");
  return revision;
}

export async function scanKnowledge(project: Project, expected?: string) {
  const budget = { bytes: MAX_BYTES, truncated: false };
  const chunks: KnowledgeChunk[] = [];
  try {
    const { revision, sources } = await readProject(project, { budget, expected });
    // Round-robin so a long file cannot crowd out the rest of a project.
    const active = sources.map((file) => extract(file, budget));
    while (active.length) {
      const next = active.shift()!;
      const chunk = next.next();
      if (chunk.done) continue;
      if (chunks.length >= MAX_CHUNKS) {
        budget.truncated = true;
        break;
      }
      chunks.push(chunk.value);
      active.push(next);
    }
    return { revision, chunks, truncated: budget.truncated };
  } catch {
    throw new Error("BOT_SEARCH_FAILED");
  }
}

export async function validateKnowledge(
  project: Project,
  chunks: readonly Candidate[],
): Promise<KnowledgeChunk[]> {
  const candidates = chunks
    .slice(0, MAX_CHUNKS)
    .filter(
      (c) =>
        typeof c?.path === "string" &&
        allowed(c.path) &&
        typeof c.revision === "string" &&
        (project.kind === "git"
          ? COMMIT.test(c.revision)
          : /^local:[a-f0-9]{64}$/.test(c.revision)) &&
        Number.isSafeInteger(c.line) &&
        c.line > 0 &&
        typeof c.textHash === "string" &&
        /^[a-f0-9]{64}$/.test(c.textHash),
    );
  if (!candidates.length) return [];
  try {
    const budget = { bytes: MAX_BYTES, truncated: false };
    const { sources } = await readProject(project, {
      budget,
      wanted: new Set(candidates.map((c) => c.path)),
    });
    const ranges = new Map<string, Set<number>>();
    for (const candidate of candidates) {
      const lines = ranges.get(candidate.path) ?? new Set<number>();
      lines.add(candidate.line);
      ranges.set(candidate.path, lines);
    }
    const fresh = new Map<string, KnowledgeChunk>();
    for (const file of sources) {
      const lines = ranges.get(file.path)!;
      for (const c of extract(file, budget)) {
        if (lines.delete(c.line)) fresh.set(JSON.stringify([c.path, c.line]), c);
        if (!lines.size) break;
      }
    }
    return candidates.flatMap((c) => {
      const current = fresh.get(JSON.stringify([c.path, c.line]));
      return current && c.revision === current.revision && sha256(current.text) === c.textHash
        ? [current]
        : [];
    });
  } catch {
    return [];
  }
}
