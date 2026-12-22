import assert from "node:assert/strict";
import { chmod, lstat, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { onTestFinished, test } from "vitest";
import { preferences } from "./preferences.js";

async function workspace() {
  const base = await mkdtemp(join(tmpdir(), "kipivo-preferences-"));
  onTestFinished(() => rm(base, { recursive: true, force: true }));
  return base;
}

const load = { type: "devicePreferences", migrate: true };
const change = { ...load, migrate: false };
const model = JSON.stringify(["pi", "google-antigravity", "example"]);
const selection = { model, effort: "high", fast: false };
const account = { type: "modelPreference", owner: "a".repeat(64) };

test("SQLite imports legacy values once, patches individual settings and keeps builds separate", async () => {
  const root = await workspace();
  const dev = join(root, ".kipivo-dev");
  const prod = join(root, ".kipivo");
  const initial = { locale: "en", favorites: [model] };
  assert.deepEqual(preferences(dev, { ...load, ...initial }), { ...initial, theme: null });
  preferences(dev, { ...change, locale: "zh-CN" });
  preferences(dev, { ...change, favorites: [] });
  assert.deepEqual(preferences(dev, { ...load, ...initial, theme: "dark" }), {
    locale: "zh-CN",
    theme: "dark",
    favorites: [],
  });
  assert.deepEqual(preferences(prod, load), { locale: null, theme: null, favorites: null });
  const path = join(dev, "settings.sqlite");
  if (process.platform !== "win32") assert.equal((await lstat(path)).mode & 0o077, 0);
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    assert.equal(db.prepare("SELECT count(*) AS n FROM preferences").get()?.n, 3);
  } finally {
    db.close();
  }
});

test("only model identity, effort and speed survive, scoped to the current account or guest", async () => {
  const root = await workspace();
  preferences(root, {
    ...account,
    selection: { ...selection, access: "fullAccess", draft: "example" },
  });
  assert.deepEqual(preferences(root, { ...account, owner: "guest" }), { selection: null });
  assert.deepEqual(preferences(root, { ...account, owner: "b".repeat(64) }), { selection: null });
  assert.deepEqual(preferences(root, account), { selection });
  for (const owner of [null, "device", "temporary", "../guest", "a".repeat(65)]) {
    assert.throws(() => preferences(root, { ...account, owner, selection }));
  }
  for (const invalid of [{ model: "invalid" }, { effort: "invalid" }, { fast: "true" }]) {
    assert.throws(() => preferences(root, { ...account, selection: { ...selection, ...invalid } }));
  }
  assert.deepEqual(preferences(root, account), { selection });
});

test("bad fields cannot partially change the device preferences", async () => {
  const root = await workspace();
  preferences(root, { ...change, theme: "light" });
  for (const invalid of [
    { locale: "bad" },
    { favorites: [model, 1] },
    { favorites: [JSON.stringify(["generic", "local", "example"])] },
  ])
    assert.throws(() => preferences(root, { ...change, theme: "dark", ...invalid }));
  assert.deepEqual(preferences(root, load), { theme: "light", favorites: null, locale: null });
});

test.skipIf(process.platform === "win32")("rejects linked or shared databases", async () => {
  const root = await workspace();
  const file = join(root, "settings.sqlite");
  const other = join(root, "other");
  await writeFile(other, "", { mode: 0o600 });
  await symlink(other, file);
  assert.throws(() => preferences(root, load));
  assert.equal((await lstat(other)).size, 0);
  await rm(file);
  preferences(root, load);
  await chmod(file, 0o644);
  assert.throws(() => preferences(root, load));
});
