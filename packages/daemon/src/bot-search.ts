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
const extensions = [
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
const excluded =
  /(^|\/)(\.|(?:node_modules|dist|build|out|target|coverage|vendor)(?:\/|$))|secret|credentials?|private[-_]?key|password|\.env\b/i;

function hit(project: Project, file: string, line: number, revision: string, text: string): Hit {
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
async function searchDirectory(project: Project, query: string) {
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
      if (--remaining < 0 || bytes <= 0) break;
      const file = directory + entry.name;
      if (excluded.test(file) || entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (file.split("/").length < 9) pending.push(file + "/");
        continue;
      }
      if (!entry.isFile() || !extensions.includes(path.extname(file).slice(1))) continue;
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
          if (!text.includes(query)) continue;
          hits.push(hit(project, file, index + 1, "local", text));
          if (hits.length === 6) return hits;
        }
      } finally {
        await handle.close();
      }
    }
  }
  return hits;
}

export async function findSources(project: Project, query: string) {
  if (project.kind === "directory") return searchDirectory(project, query);
  const git = async (args: string[]) =>
    (
      await execute("git", ["-c", "core.quotePath=false", "-c", "core.fsmonitor=false", ...args], {
        cwd: project.rootPath,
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
      "-e",
      query,
      revision,
      "--",
      ...extensions.map((s) => "*." + s),
    ]);
  } catch (error) {
    if ((error as { code?: number }).code === 1) return hits;
    throw new Error("BOT_SEARCH_FAILED");
  }
  for (const entry of output.split("\n")) {
    const match = /^[a-f0-9]+:([^:]+):(\d+):(.*)$/.exec(entry);
    if (!match || excluded.test(match[1]!)) continue;
    hits.push(hit(project, match[1]!, Number(match[2]), revision, match[3]!));
    if (hits.length === 6) break;
  }
  return hits;
}
