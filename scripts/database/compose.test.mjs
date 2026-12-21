import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { test } from "vitest";
import { localDatabase, projectName } from "./compose.mjs";

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), "kipivo-db-test-"));
  t.onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  return join(directory, ".env");
}

test("local setup creates private settings once and reuses them", (t) => {
  const file = fixture(t);
  const first = localDatabase(file, {});
  const contents = readFileSync(file, "utf8");
  const saved = parseEnv(contents);
  assert.equal(first.dbPort, "55431");
  assert.ok(saved.DATABASE_URL === first.url);
  assert.equal(new URL(first.url).host, "127.0.0.1:55431");
  assert.equal(saved.BETTER_AUTH_URL, "http://127.0.0.1:3100");
  assert.equal(saved.API_UPSTREAM_URL, "http://127.0.0.1:3101");
  assert.ok(saved.BETTER_AUTH_SECRET.length >= 32);
  assert.ok(first.password.length >= 32 && first.password !== saved.BETTER_AUTH_SECRET);
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);

  const second = localDatabase(file, {});
  assert.ok(second.url === first.url);
  assert.ok(readFileSync(file, "utf8") === contents);
});

test("separate worktrees have distinct project names and configurable ports", (t) => {
  const file = fixture(t);
  const other = fixture(t);
  assert.notEqual(projectName(file), projectName(other));
  assert.match(projectName(file), /^kipivo-[0-9a-f]{12}$/);
  const { url } = localDatabase(file, {
    KIPIVO_DB_PORT: "55432",
    WEB_PORT: "3200",
    API_PORT: "3201",
  });
  const saved = parseEnv(readFileSync(file, "utf8"));
  assert.equal(new URL(url).port, "55432");
  assert.equal(saved.BETTER_AUTH_URL, "http://127.0.0.1:3200");
  assert.equal(saved.API_UPSTREAM_URL, "http://127.0.0.1:3201");
  assert.ok(localDatabase(file, {}).url === url);
  assert.throws(() => localDatabase(file, { KIPIVO_DB_PORT: "55431" }), /do not match/);
});

test("setup refuses external or conflicting settings without changing the file", (t) => {
  const file = fixture(t);
  const external = "postgresql://db.example.com/live";
  assert.throws(() => localDatabase(file, { DATABASE_URL: external }), /do not match/);
  assert.ok(!existsSync(file));

  for (const original of [
    "CUSTOM_KEY=keep-me\n",
    "DATABASE_URL=" + external,
    "KIPIVO_DB_PORT=55431\nDATABASE_URL=postgresql://kipivo:example@127.0.0.1:55431/other",
  ]) {
    writeFileSync(file, original);
    assert.throws(() => localDatabase(file, {}), /do not match/);
    assert.equal(readFileSync(file, "utf8"), original);
  }
});

test("invalid and conflicting ports cannot create a configuration", (t) => {
  const file = fixture(t);
  for (const value of ["0", "65536", "127.0.0.1:5432", "3100", "3101"]) {
    assert.throws(() => localDatabase(file, { KIPIVO_DB_PORT: value }), /port|different/);
  }
  assert.ok(!existsSync(file));
});
