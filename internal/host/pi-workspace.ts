import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, realpathSync } from "node:fs";
import { readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
// Loaded explicitly by Kipivo for Pi workspace writes. Pi supplies the tool schemas
// and edit implementation. Keep the unrestricted edit, write and shell tools disabled.
import {
  createEditTool,
  createWriteTool,
  type EditOperations,
  type ExtensionAPI,
  type WriteOperations,
} from "@earendil-works/pi-coding-agent";

const blocked =
  /^(?:\.{1,2}|\.git|\.pi|\.codex|\.agents|\.kipivo(?:-dev|-mygo)?|\.env(?:\..*)?|\.ssh|\.aws|\.npmrc|\.netrc|\.pgpass|id_(?:rsa|ed25519|ecdsa|dsa)|.+\.(?:pem|key|p12|pfx|kdbx))$/i;

export function workspaceOperations(cwd: string): EditOperations & WriteOperations {
  const root = realpathSync(cwd);
  function check(path: string, directory = false) {
    const local = relative(root, path);
    const parts = local ? local.split(sep) : [];
    if (isAbsolute(local) || (!directory && !local) || realpathSync(root) !== root)
      throw new Error("Expected a project path");
    let current = root;
    for (const part of parts) {
      // Match the host's simple lowercase mapping without changing the path.
      const name = part.replaceAll("İ", "i").toLowerCase();
      if (blocked.test(name) || (process.platform === "win32" && /:|[. ]$/.test(part)))
        throw new Error("Restricted project path");
      current = join(current, part);
      const entry = lstatSync(current, { throwIfNoEntry: false });
      if (current === join(root, local) && !directory) {
        if (entry && (!entry.isFile() || entry.nlink !== 1))
          throw new Error("Expected a regular file");
        return { path: current, mode: entry?.mode };
      }
      if (!entry && directory) mkdirSync(current);
      else if (!entry?.isDirectory() || realpathSync(current) !== current)
        throw new Error("Expected a project directory without links");
    }
    if (!directory) throw new Error("Expected a project file");
    return { path: current };
  }

  return {
    mkdir: async (path) => {
      check(path, true);
    },
    access: async (path) => {
      check(path);
    },
    readFile: async (path) => readFile(check(path).path),
    async writeFile(path, content) {
      const target = check(path);
      // Replace the entry itself, so a link at the destination is never followed.
      const temporary = join(dirname(target.path), ".kipivo-" + randomUUID());
      await writeFile(temporary, content, { flag: "wx", mode: target.mode });
      try {
        await rename(temporary, check(path).path);
      } finally {
        await unlink(temporary).catch(() => {});
      }
    },
  };
}

export default function register(pi: ExtensionAPI) {
  const cwd = process.cwd();
  const operations = workspaceOperations(cwd);
  pi.registerTool({ ...createEditTool(cwd, { operations }), name: "project_edit" });
  pi.registerTool({ ...createWriteTool(cwd, { operations }), name: "project_write" });
}
