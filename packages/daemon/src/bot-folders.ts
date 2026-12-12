import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { BotFolderPort } from "@kipivo/core";

function overlaps(a: string, b: string) {
  const normalize = (s: string) => (process.platform === "linux" ? s : s.normalize().toLowerCase());
  const [x, y] = [normalize(a), normalize(b)];
  return x === y || x.startsWith(y + path.sep) || y.startsWith(x + path.sep);
}

// Canonical paths are the grants. Re-check on use so replacing a root with a symlink revokes it.
export function createBotFolders(stateDir: string): BotFolderPort {
  const state = fs.realpathSync.native(stateDir);
  function inspect(requested: string) {
    try {
      if (!path.isAbsolute(requested) || /[\0\r\n]/.test(requested)) throw new Error();
      const rootPath = fs.realpathSync.native(requested);
      if (
        !fs.statSync(rootPath).isDirectory() ||
        path.parse(rootPath).root === rootPath ||
        rootPath === os.homedir() ||
        overlaps(rootPath, state) ||
        /(^|[/\\])\.(git|ssh|gnupg|aws|kipivo)([/\\]|$)/i.test(rootPath)
      )
        throw new Error();
      const git = fs.lstatSync(path.join(rootPath, ".git"), { throwIfNoEntry: false });
      if (git && !git.isDirectory()) throw new Error();
      return {
        kind: git ? ("git" as const) : ("directory" as const),
        rootPath,
        name: path.basename(rootPath),
      };
    } catch {
      throw new Error("BOT_FOLDER_INVALID");
    }
  }
  return {
    inspect(requested, existing) {
      const project = inspect(requested);
      if (existing.some((p) => overlaps(p.rootPath, project.rootPath)))
        throw new Error("BOT_FOLDER_OVERLAP");
      return project;
    },
    valid(project) {
      try {
        const current = inspect(project.rootPath);
        return current.rootPath === project.rootPath && current.kind === project.kind;
      } catch {
        return false;
      }
    },
  };
}
