import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import { constants } from "node:fs";
import os from "node:os";
import path from "node:path";
import { redactSecrets } from "@kipivo/core";
import type { BotTurn, Project } from "@kipivo/protocol/domain";

const execute = promisify(execFile);
export type Hit = BotTurn["references"][number] & { excerpt: string };
export const sourceExtensions = [
  "ts",
  "tsx",
  "js",
  "jsx",
  "rs",
  "py",
  "go",
  "md",
  "java",
  "css",
  "vue",
  "swift",
  "txt",
  "html",
  "c",
  "cpp",
  "h",
  "kt",
  "rb",
  "sh",
  "sql",
  "toml",
];
export const excludedSourcePath =
  /(^|\/)(\.|(?:node_modules|dist|build|out|target|coverage|vendor)(?:\/|$))|secret|credentials?|private[-_]?key|password|\.env\b/i;

function hit(
  project: Project,
  { file, line, revision, text }: { file: string; line: number; revision: string; text: string },
): Hit {
  return {
    projectId: project.id,
    projectName: project.name,
    path: file,
    line,
    revision,
    excerpt: redactSecrets(text).slice(0, 320),
  };
}

// Plain folders have no commit boundary. Read only small, single-link text files under the grant.
async function searchDirectory(project: Project, query: string | string[], signal?: AbortSignal) {
  const hits: Hit[] = [];
  const pending = [""];
  let remaining = 1500,
    bytes = 4 * 1024 * 1024;
  while (pending.length && remaining > 0 && bytes > 0) {
    const directory = pending.shift()!;
    const absolute = path.join(project.rootPath, directory);
    if ((await fs.realpath(absolute)) !== absolute) continue;
    const dir = await fs.opendir(absolute);
    for await (const entry of dir) {
      signal?.throwIfAborted();
      if (--remaining < 0 || bytes <= 0) break;
      const file = directory + entry.name;
      if (excludedSourcePath.test(file) || entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (file.split("/").length < 9) pending.push(file + "/");
        continue;
      }
      if (!entry.isFile() || !sourceExtensions.includes(path.extname(file).slice(1))) continue;
      const full = path.join(project.rootPath, file);
      if ((await fs.realpath(full)) !== full) continue;
      const handle = await fs.open(
        full,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      try {
        const stat = await handle.stat();
        if (!stat.isFile() || stat.nlink !== 1 || stat.size > Math.min(128 * 1024, bytes)) continue;
        const buffer = Buffer.alloc(stat.size);
        const { bytesRead } = await handle.read(buffer, 0, stat.size, 0);
        bytes -= bytesRead;
        if (buffer.includes(0)) continue;
        const lines = buffer.toString("utf8").split(/\r?\n/);
        for (const [index, text] of lines.entries()) {
          if (
            typeof query === "string"
              ? !text.includes(query)
              : !query.some((term) => text.toLowerCase().includes(term))
          )
            continue;
          hits.push(hit(project, { file, line: index + 1, revision: localRevision(buffer), text }));
          if (hits.length === 6) return hits;
        }
      } finally {
        await handle.close();
      }
    }
  }
  return hits;
}

export async function findSources(
  project: Project,
  query: string | string[],
  signal?: AbortSignal,
) {
  if (project.kind === "directory") return searchDirectory(project, query, signal);
  const git = gitReader(project, signal);
  if ((await git(["rev-parse", "--show-prefix"])).trim()) throw new Error("BOT_GIT_ROOT_REQUIRED");
  const revision = (await git(["rev-parse", "--verify", "HEAD^{commit}"])).trim();
  const hits: Hit[] = [];
  let output: string;
  try {
    output = await git([
      "grep",
      "--no-textconv",
      "-n",
      "-I",
      "-F",
      "--no-color",
      ...(typeof query === "string"
        ? ["-e", query]
        : ["-i", ...query.flatMap((term) => ["-e", term])]),
      revision,
      "--",
      ...sourceExtensions.map((s) => "*." + s),
    ]);
  } catch (error) {
    if ((error as { code?: number }).code === 1) return hits;
    throw new Error("BOT_SEARCH_FAILED");
  }
  for (const entry of output.split("\n")) {
    const match = /^[a-f0-9]+:([^:]+):(\d+):(.*)$/.exec(entry);
    if (!match || excludedSourcePath.test(match[1]!)) continue;
    hits.push(hit(project, { file: match[1]!, line: Number(match[2]), revision, text: match[3]! }));
    if (hits.length === 6) break;
  }
  return hits;
}

function gitReader(project: Project, signal?: AbortSignal) {
  const git = async (args: string[]) =>
    (
      await execute("git", ["-c", "core.quotePath=false", "-c", "core.fsmonitor=false", ...args], {
        cwd: project.rootPath,
        signal,
        timeout: 5000,
        maxBuffer: 512 * 1024,
        encoding: "utf8",
        env: {
          PATH: process.env.PATH,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: os.devNull,
          GIT_NO_LAZY_FETCH: "1",
          GIT_TERMINAL_PROMPT: "0",
          GIT_ALLOW_PROTOCOL: "",
        },
      })
    ).stdout;
  return git;
}

const aliases: Record<string, string[]> = {
  登录: ["login", "signIn"],
  注册: ["signUp", "register"],
  授权: ["authorize", "permission"],
  审批: ["approval"],
  任务: ["task"],
  调度: ["scheduler"],
  配置: ["config"],
  国际化: ["i18n", "locale"],
  存储: ["storage"],
  路由: ["router"],
  密码: ["password"],
  工作区: ["workspace"],
  会话: ["session"],
  测试: ["test"],
};
export function searchTerms(question: string) {
  const terms: string[] = [];
  for (const [key, words] of Object.entries(aliases))
    if (question.includes(key)) terms.push(...words);
  const stop = new Set(
    "what when where how why which does can are the this that with for please find show about from code file files project function explain work works and".split(
      " ",
    ),
  );
  const tokens = question.match(/[a-zA-Z_][a-zA-Z_0-9.-]{2,63}|[\p{Script=Han}]{2,20}/gu) ?? [];
  for (const token of tokens.sort((a, b) => b.length - a.length))
    if (!stop.has(token.toLowerCase())) terms.push(token);
  return [...new Set(terms.map((t) => t.toLowerCase()))].slice(0, 6);
}
export function localRevision(data: Buffer) {
  return "local:" + createHash("sha256").update(data).digest("hex");
}

// Accept only an existing turn's reference, never a client-supplied path.
export async function readSource(project: Project, ref: BotTurn["references"][number]) {
  const file = ref.path;
  if (
    excludedSourcePath.test(file) ||
    path.isAbsolute(file) ||
    file.includes("\\") ||
    file.split("/").some((part) => !part || part.startsWith(".")) ||
    !sourceExtensions.includes(path.extname(file).slice(1))
  )
    throw new Error("BOT_SOURCE_CHANGED");
  let text: string;
  if (project.kind === "directory") {
    const full = path.join(project.rootPath, file);
    if ((await fs.realpath(full)) !== full) throw new Error("BOT_SOURCE_CHANGED");
    const handle = await fs.open(
      full,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 128 * 1024)
        throw new Error("BOT_SOURCE_CHANGED");
      const bytes = Buffer.alloc(stat.size);
      await handle.read(bytes, 0, stat.size, 0);
      if (localRevision(bytes) !== ref.revision) throw new Error("BOT_SOURCE_CHANGED");
      text = bytes.toString("utf8");
    } finally {
      await handle.close();
    }
  } else {
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(ref.revision))
      throw new Error("BOT_SOURCE_CHANGED");
    const git = gitReader(project);
    if ((await git(["rev-parse", "--show-prefix"])).trim()) throw new Error("BOT_SOURCE_CHANGED");
    text = await git(["cat-file", "blob", ref.revision + ":" + file]);
  }
  const lines = text.split(/\r?\n/);
  if (ref.line > lines.length) throw new Error("BOT_SOURCE_CHANGED");
  const startLine = Math.max(1, ref.line - 5);
  return {
    startLine,
    lines: lines
      .slice(startLine - 1, ref.line + 5)
      .map((line) => redactSecrets(line).slice(0, 500)),
  };
}
