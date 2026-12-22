import assert from "node:assert/strict";
import { chmod, lstat, mkdtemp, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished, test } from "vitest";
import { connectionFor, settings } from "./providers.js";

async function workspace() {
  const base = await mkdtemp(join(tmpdir(), "kipivo-profile-"));
  onTestFinished(() => rm(base, { recursive: true, force: true }));
  return base;
}

const list = { type: "list" };
const save = {
  type: "save",
  name: "Example",
  model: "sample",
  baseUrl: "https://model.example.test/v1",
  apiKey: "synthetic",
  contextWindow: 32768,
};

test("the store separates app profiles, masks credentials, and requires a fresh key when the URL changes", async () => {
  const home = await workspace();
  const root = join(home, ".kipivo-dev");
  const prod = join(home, ".kipivo");
  assert.deepEqual(await settings(root, list), []);
  const [first] = await settings(root, save);
  assert.ok(first && first.hasKey && !("apiKey" in first));
  assert.deepEqual(await settings(prod, list), []);
  if (process.platform !== "win32") {
    assert.equal((await lstat(root)).mode & 0o777, 0o700);
    assert.equal((await lstat(join(root, "providers.json"))).mode & 0o777, 0o600);
  }
  const edit = { ...save, id: first.id, apiKey: null, model: "second" };
  await assert.rejects(settings(root, { ...edit, baseUrl: "https://another.example.test" }));
  assert.deepEqual(await settings(root, list), [first]);
  const [updated] = await settings(root, edit);
  assert.ok(updated?.hasKey && updated.id !== first.id);
  await assert.rejects(connectionFor(root, first.id));
  assert.equal((await connectionFor(root, updated.id)).model.id, "second");
  assert.deepEqual(await settings(root, { type: "remove", id: updated.id }), []);
  await assert.rejects(connectionFor(root, updated.id));
});

test("only local HTTP or HTTPS model endpoints, valid bounds and saved provider IDs are accepted", async () => {
  const root = await workspace();
  for (const patch of [
    { baseUrl: "http://example.test/v1" },
    { baseUrl: "file:///project" },
    { baseUrl: "https://user@example.test/v1" },
    { baseUrl: "https://example.test/v1?query=data" },
    { apiKey: null },
    { name: " " },
    { model: "a\nb" },
    { apiKey: "invalid\nvalue" },
    { contextWindow: 16 },
    { id: "missing" },
  ])
    await assert.rejects(settings(root, { ...save, ...patch }));
  const [local] = await settings(root, {
    ...save,
    baseUrl: "http://127.0.0.1:1234/v1/",
    apiKey: null,
  });
  assert.ok(local && !local.hasKey);
  assert.equal(local.baseUrl, "http://127.0.0.1:1234/v1");
});

test.skipIf(process.platform === "win32")(
  "provider storage rejects unsafe profiles, links and permissive files",
  async () => {
    const home = await workspace();
    const other = join(home, "other");
    await symlink(home, other);
    await assert.rejects(settings(other, save));
    const file = join(home, "providers.json");
    await writeFile(file, "[]", { mode: 0o600 });
    await chmod(file, 0o644);
    await assert.rejects(settings(home, list));
    await rm(file);
    await symlink("missing", file);
    await assert.rejects(settings(home, save));
  },
);

test("concurrent saves keep every provider under the cross-process lock", async () => {
  const root = await workspace();
  const inputs = Array.from({ length: 12 }, (_, index) => ({
    ...save,
    name: `Provider ${index}`,
  }));
  await Promise.all(inputs.map((input) => settings(root, input)));
  const stored = await settings(root, list);
  assert.equal(stored.length, inputs.length);
  assert.deepEqual(
    stored.map((item) => item.name).sort(),
    inputs.map((input) => input.name).sort(),
  );
});

test("a stale provider lock is cleared instead of blocking saves", async () => {
  const root = await workspace();
  const lock = join(root, ".providers.lock");
  await writeFile(lock, "", { mode: 0o600 });
  const past = new Date(Date.now() - 20_000);
  await utimes(lock, past, past);
  const [saved] = await settings(root, save);
  assert.ok(saved?.hasKey);
  assert.equal((await settings(root, list)).length, 1);
});
