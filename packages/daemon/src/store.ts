import { closeSync, lstatSync, openSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import type { Job, TaskStore } from "@kipivo/core";
import { taskSchema } from "@kipivo/protocol/tasks";

function record(row: Record<string, SQLOutputValue>): Job {
  const { owner, summary, root, identity, provider, goal, answer } = row;
  if (
    typeof owner !== "string" ||
    typeof summary !== "string" ||
    typeof root !== "string" ||
    typeof identity !== "string" ||
    typeof provider !== "string" ||
    typeof goal !== "string" ||
    !(answer === null || typeof answer === "string")
  )
    throw new Error("Invalid task data");
  return {
    owner,
    task: taskSchema.parse(JSON.parse(summary)),
    root,
    identity,
    provider,
    goal,
    answer,
  };
}

export function openStore(directory: string): TaskStore & { close(): void } {
  const path = join(directory, "queue.sqlite");
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info) closeSync(openSync(path, "wx", 0o600));
  else if (
    !info.isFile() ||
    info.nlink !== 1 ||
    (process.geteuid && (info.uid !== process.geteuid() || info.mode & 0o077))
  )
    throw new Error("Invalid task store");
  const db = new DatabaseSync(path);
  try {
    // Take the write lock before retaining any locks across transactions. If
    // contenders first retain shared locks, none can upgrade to exclusive.
    db.exec(`
      PRAGMA busy_timeout = 100;
      BEGIN EXCLUSIVE;
      PRAGMA locking_mode = EXCLUSIVE;
      COMMIT;
      PRAGMA busy_timeout = 0;
      PRAGMA journal_mode = DELETE;
      PRAGMA synchronous = FULL;
      PRAGMA secure_delete = ON;
      CREATE TABLE IF NOT EXISTS jobs (
        owner TEXT NOT NULL, id TEXT NOT NULL, summary TEXT, root TEXT, identity TEXT,
        provider TEXT, goal TEXT, answer TEXT, PRIMARY KEY(owner, id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_jobs_owner_created
        ON jobs (owner, json_extract(summary, '$.createdAt') DESC)
        WHERE summary IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_jobs_pending
        ON jobs (coalesce(json_extract(summary, '$.dueAt'), json_extract(summary, '$.createdAt')))
        WHERE json_extract(summary, '$.status') IN ('queued', 'running');
      CREATE INDEX IF NOT EXISTS idx_jobs_tombstones
        ON jobs (owner)
        WHERE summary IS NULL;
    `);
    const list = db.prepare(`SELECT summary FROM jobs WHERE owner = ? AND summary IS NOT NULL
      ORDER BY json_extract(summary, '$.createdAt') DESC, rowid DESC`);
    const pending = db.prepare(`SELECT * FROM jobs
      WHERE json_extract(summary, '$.status') IN ('queued', 'running')
      ORDER BY coalesce(json_extract(summary, '$.dueAt'), json_extract(summary, '$.createdAt')), rowid`);
    const find = db.prepare("SELECT * FROM jobs WHERE owner = ? AND id = ?");
    const save =
      db.prepare(`INSERT INTO jobs (owner, id, summary, root, identity, provider, goal, answer)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (owner, id) DO UPDATE SET summary = excluded.summary, answer = excluded.answer
      WHERE jobs.summary IS NOT NULL`);
    // Keep a bounded set of content-free tombstones so redelivered submissions cannot
    // recreate recently removed tasks while preventing unbounded table growth.
    const remove =
      db.prepare(`UPDATE jobs SET summary = NULL, root = NULL, identity = NULL, provider = NULL,
      goal = NULL, answer = NULL WHERE owner = ? AND id = ?`);
    const pruneTombstones = db.prepare(`DELETE FROM jobs WHERE rowid IN (
      SELECT rowid FROM jobs WHERE owner = ? AND summary IS NULL
      ORDER BY rowid DESC LIMIT -1 OFFSET 1024
    )`);
    return {
      list: (owner) =>
        list.all(owner).map(({ summary }) => taskSchema.parse(JSON.parse(String(summary)))),
      pending: () => pending.all().map(record),
      find(owner, id) {
        const row = find.get(owner, id);
        return !row ? undefined : row.summary === null ? "removed" : record(row);
      },
      save(job) {
        if (
          save.run(
            job.owner,
            job.task.id,
            JSON.stringify(job.task),
            job.root,
            job.identity,
            job.provider,
            job.goal,
            job.answer,
          ).changes !== 1
        )
          throw new Error("Task conflict");
      },
      remove(owner, id) {
        remove.run(owner, id);
        pruneTombstones.run(owner);
      },
      close() {
        db.close();
      },
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
