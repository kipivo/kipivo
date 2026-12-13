import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

// A dedicated rollback journal lock is released by the OS even on process death.
// Never unlink the lock file: contenders must always lock the same inode.
export function acquireHostLease(stateDir: string) {
  const run = path.join(stateDir, "run");
  fs.mkdirSync(run, { recursive: true, mode: 0o700 });
  const lock = new DatabaseSync(path.join(run, "host.lock"));
  try {
    lock.exec("PRAGMA busy_timeout=0; BEGIN EXCLUSIVE");
  } catch (cause) {
    lock.close();
    if ((cause as { errcode?: number }).errcode === 5)
      throw new Error("KIPIVO_HOST_BUSY: a daemon already owns this state directory", { cause });
    throw cause;
  }
  return () => lock.close();
}
