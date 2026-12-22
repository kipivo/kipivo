import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, opendir, realpath, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import { int, obj, opt, str } from "@earendil-works/pi-schema";
import { browserTool } from "./browser.js";
import type { NativeTools } from "./native-tools.js";
import { searchTool } from "./search.js";

export type Access = "readOnly" | "workspaceWrite" | "fullAccess";

const path = str({
  minLength: 1,
  maxLength: 1024,
  description: "Relative path within the project",
});
const listArgs = obj({ path });
const readArgs = obj({ path, startLine: opt(int({ minimum: 1 })) });
const writeArgs = obj({ path, content: str({ maxLength: 65536 }) });
const editArgs = obj({ path, before: str({ minLength: 1 }), after: str() });
const blocked =
  /^(?:\.{1,2}|\.git|\.pi|\.codex|\.agents|\.kipivo(?:-dev)?|\.env(?:\..*)?|\.ssh|\.aws|\.npmrc|\.netrc|\.pgpass|id_(?:rsa|ed25519|ecdsa|dsa)|.+\.(?:pem|key|p12|pfx|kdbx))$/i;
const maxFileBytes = 1024 * 1024;

// Keep filesystem errors and absolute paths out of the model's transcript.
async function execute(
  signal: AbortSignal | undefined,
  run: () => Promise<string | AgentToolResult>,
): Promise<AgentToolResult> {
  signal?.throwIfAborted();
  try {
    const result = await run();
    if (typeof result !== "string") return result;
    return { content: [{ type: "text", text: result }], details: undefined };
  } catch {
    throw new Error(
      "Operation failed. Check the relative path, file type, size and permissions. Links and private configuration paths are restricted.",
    );
  }
}

export function projectTools(root: string, access: Access, native?: NativeTools) {
  // A user may select their profile itself or a parent of it as a project.
  if (root.split(/[\\/]/).some((part) => blocked.test(part))) return [];
  async function locate(input: string, mode: "dir" | "read" | "write") {
    if (isAbsolute(input) || (await realpath(root)) !== root) throw new Error();
    const parts = input.split(/[\\/]/);
    if (parts[0] === ".") parts.shift();
    if (mode === "dir" && parts.at(-1) === "") parts.pop();
    if (
      (!parts.length && mode !== "dir") ||
      parts.some((part) => !part || blocked.test(part) || /[:\0]|[. ]$/.test(part))
    )
      throw new Error();
    let current = root;
    for (const [index, part] of parts.entries()) {
      current = join(current, part);
      const entry = await lstat(current).catch((error: NodeJS.ErrnoException) => {
        if (mode === "write" && error.code === "ENOENT") return undefined;
        throw error;
      });
      if (index === parts.length - 1 && mode !== "dir") {
        if (entry && (!entry.isFile() || entry.nlink !== 1)) throw new Error();
        return { file: current, mode: entry?.mode };
      }
      if (!entry) await mkdir(current);
      else if (!entry.isDirectory()) throw new Error();
      if ((await realpath(current)) !== current) throw new Error();
    }
    return { file: current };
  }

  async function read(input: string) {
    const { file } = await locate(input, "read");
    const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.nlink !== 1 || info.size > maxFileBytes) throw new Error();
      const data = await handle.readFile();
      if (data.includes(0)) throw new Error();
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data);
    } finally {
      await handle.close();
    }
  }

  async function write(input: string, content: string, signal?: AbortSignal) {
    if (access === "readOnly" || Buffer.byteLength(content) > maxFileBytes) throw new Error();
    const target = await locate(input, "write");
    const temp = join(dirname(target.file), ".kipivo-" + randomUUID());
    await writeFile(temp, content, { flag: "wx", mode: target.mode ?? 0o600 });
    try {
      const { file } = await locate(input, "write");
      signal?.throwIfAborted();
      await rename(temp, file);
    } finally {
      await unlink(temp).catch(() => {});
    }
    return "Saved.";
  }

  const list: AgentTool<typeof listArgs> = {
    name: "list",
    label: "List files",
    parameters: listArgs,
    description: "List up to 200 files and directories. Use . for the project root.",
    execute: (_id, { path }, signal) =>
      execute(signal, async () => {
        const entries = [];
        const dir = await opendir((await locate(path, "dir")).file);
        for await (const item of dir) {
          if (blocked.test(item.name) || (!item.isDirectory() && !item.isFile())) continue;
          entries.push(item.name + (item.isDirectory() ? "/" : ""));
          if (entries.length === 200) break;
        }
        return entries.sort().join("\n").slice(0, 8000) || "(empty)";
      }),
  };
  const readFile: AgentTool<typeof readArgs> = {
    name: "read",
    label: "Read file",
    parameters: readArgs,
    description: "Read a UTF-8 text file, starting at a 1-based line. Files up to 1 MiB.",
    execute: (_id, { path, startLine = 1 }, signal) =>
      execute(signal, async () => {
        const text = (await read(path))
          .split("\n")
          .slice(startLine - 1)
          .join("\n");
        return text.length > 8000 ? text.slice(0, 8000) + "\n[truncated]" : text || "(empty)";
      }),
  };
  const tools: AgentTool[] = [list, readFile];
  if (native) tools.push(searchTool(native, read));
  if (access === "readOnly") return tools;
  const writeFileTool: AgentTool<typeof writeArgs> = {
    name: "write",
    label: "Write file",
    parameters: writeArgs,
    description: "Create or replace a project text file. Creates missing parent directories.",
    execute: (_id, { path, content }, signal) =>
      execute(signal, () => write(path, content, signal)),
  };
  const edit: AgentTool<typeof editArgs> = {
    name: "edit",
    label: "Edit file",
    parameters: editArgs,
    description: "Replace an exact, unique occurrence of before with after in a project file.",
    execute: (_id, { path, before, after }, signal) =>
      execute(signal, async () => {
        const original = await read(path);
        if (!original.includes(before) || original.indexOf(before) !== original.lastIndexOf(before))
          return {
            isError: true,
            content: [
              { type: "text", text: "No changes. The expected text must match exactly once." },
            ],
            details: undefined,
          };
        return write(
          path,
          original.replace(before, () => after),
          signal,
        );
      }),
  };
  tools.push(writeFileTool, edit);
  if (native && access === "fullAccess") tools.push(browserTool(native));
  return tools;
}
