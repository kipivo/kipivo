import { execFile } from "node:child_process";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { Run } from "@kipivo/protocol/domain";

const execute = promisify(execFile);

// A temporary index includes untracked and staged changes without disturbing the real index.
// Git's tree object ID binds checks and merge to exactly the files shown by this diff.
export async function reviewRun(run: Run, root: string) {
  const cwd = run.worktreePath;
  if (!cwd || !run.baseSha) throw new Error("No Git worktree");
  const temp = await mkdtemp(path.join(os.tmpdir(), "kipivo-review-"));
  try {
    const index = path.join(temp, "index");
    const git = async (dir: string, args: string[], snapshot = false) => {
      const { stdout } = await execute(
        "git",
        ["-c", "core.hooksPath=" + os.devNull, "-c", "core.fsmonitor=false", ...args],
        {
          cwd: dir,
          encoding: "utf8",
          timeout: 15000,
          maxBuffer: 4 * 1024 * 1024,
          env: snapshot ? { ...process.env, GIT_INDEX_FILE: index } : process.env,
        },
      );
      return stdout;
    };
    const expectedHeadSha = (await git(root, ["rev-parse", "HEAD"])).trim();
    const realIndex = (
      await git(cwd, ["rev-parse", "--path-format=absolute", "--git-path", "index"])
    ).trim();
    await copyFile(realIndex, index);
    await git(cwd, ["add", "-A"], true);
    const digest = (await git(cwd, ["write-tree"], true)).trim();
    const diff = await git(cwd, [
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      run.baseSha,
      digest,
      "--",
    ]);
    return { runId: run.id, source: "worktree" as const, diff, digest, expectedHeadSha };
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
