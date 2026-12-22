import { closeSync, lstatSync, mkdirSync, openSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

function openPreferences(root: string) {
  if (!isAbsolute(root)) throw new Error();
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const dir = lstatSync(root);
  if (
    !dir.isDirectory() ||
    (process.geteuid && (dir.uid !== process.geteuid() || dir.mode & 0o022))
  )
    throw new Error();
  const path = join(root, "settings.sqlite");
  const file = lstatSync(path, { throwIfNoEntry: false });
  if (!file) closeSync(openSync(path, "wx", 0o600));
  else if (
    !file.isFile() ||
    file.nlink !== 1 ||
    (process.geteuid && (file.uid !== process.geteuid() || file.mode & 0o077))
  )
    throw new Error();
  return new DatabaseSync(path);
}

function modelKey(value: unknown) {
  if (typeof value !== "string" || value.length > 1024) throw new Error();
  const parts: unknown = JSON.parse(value);
  if (
    !Array.isArray(parts) ||
    parts.length !== 3 ||
    !parts.every((part) => typeof part === "string" && !/[\p{Cc}]/u.test(part)) ||
    !["codex", "pi", "kipivo", "acp"].includes(parts[0])
  )
    throw new Error();
  return JSON.stringify(parts);
}

function readValue(value: unknown): unknown {
  if (value === undefined) return null;
  if (typeof value !== "string") throw new Error();
  return JSON.parse(value);
}

function selection(input: unknown) {
  if (
    !input ||
    typeof input !== "object" ||
    !("model" in input) ||
    !("effort" in input) ||
    !("fast" in input)
  )
    throw new Error();
  const { model, effort, fast } = input;
  if (
    typeof fast !== "boolean" ||
    (effort !== null &&
      (typeof effort !== "string" ||
        !/^(none|minimal|low|medium|high|xhigh|max|ultra|persistent)$/.test(effort)))
  )
    throw new Error();
  return { model: modelKey(model), effort, fast };
}

function device(input: Record<string, unknown>) {
  const { locale, theme, favorites } = input;
  if (locale != null && locale !== "en" && locale !== "zh-CN") throw new Error();
  if (theme != null && theme !== "light" && theme !== "dark" && theme !== "system")
    throw new Error();
  if (favorites != null && !Array.isArray(favorites)) throw new Error();
  return {
    locale: locale ?? null,
    theme: theme ?? null,
    favorites: favorites == null ? null : [...new Set(favorites.map(modelKey))],
  };
}

// Only the native host selects the profile. Never accept SQL, paths, credentials
// or permission grants as preferences, even from an existing database.
export function preferences(root: string, request: Record<string, unknown>) {
  const account = request.type === "modelPreference";
  const scope = account ? request.owner : "device";
  if (typeof scope !== "string" || (account && !/^(guest|[0-9a-f]{64})$/.test(scope)))
    throw new Error();
  if (!account && (request.type !== "devicePreferences" || typeof request.migrate !== "boolean"))
    throw new Error();

  const values = account
    ? { selection: request.selection == null ? null : selection(request.selection) }
    : device(request);
  const db = openPreferences(root);
  try {
    db.exec(`
      PRAGMA busy_timeout = 2000;
      PRAGMA trusted_schema = OFF;
      BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS preferences (
        scope TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(scope, key)
      ) STRICT;
    `);
    // Legacy WebView values can fill missing rows, never overwrite a newer choice.
    const write = db.prepare(
      !account && request.migrate
        ? "INSERT OR IGNORE INTO preferences VALUES (?, ?, ?)"
        : "INSERT INTO preferences VALUES (?, ?, ?) ON CONFLICT(scope, key) DO UPDATE SET value = excluded.value",
    );
    for (const [key, value] of Object.entries(values))
      if (value != null) write.run(scope, key, JSON.stringify(value));
    const read = db.prepare("SELECT value FROM preferences WHERE scope = ? AND key = ?");
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(values)) {
      const row = read.get(scope, key);
      result[key] = readValue(row?.value);
    }
    const snapshot = account
      ? { selection: result.selection === null ? null : selection(result.selection) }
      : device(result);
    db.exec("COMMIT");
    return snapshot;
  } finally {
    db.close();
  }
}
