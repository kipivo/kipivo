import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { type TestContext, test, vi } from "vitest";
import { localDatabase, projectName } from "./compose.js";

function fixture(t: TestContext) {
  vi.stubEnv("DATABASE_URL", undefined);
  t.onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const directory = mkdtempSync(join(tmpdir(), "kipivo-db-test-"));
  t.onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  return join(directory, ".env");
}

test("local setup creates private settings once and reuses them", (t) => {
  const file = fixture(t);
  const first = localDatabase(file, {});
  const contents = readFileSync(file, "utf8");
  const saved = parseEnv(contents);
  assert.deepEqual(Object.keys(saved).sort(), [
    "API_URL",
    "APP_URL",
    "BETTER_AUTH_SECRET",
    "CREDENTIALS_KEY",
    "DATABASE_URL",
  ]);
  assert.equal(first.dbPort, "55431");
  assert.equal(saved.DB_PORT, undefined);
  assert.equal(saved.DB_PASSWORD, undefined);
  assert.equal(saved.POSTGRES_HOST_PORT, undefined);
  assert.equal(saved.POSTGRES_PASSWORD, undefined);
  assert.ok(!Object.keys(saved).some((name) => name.startsWith("KIPIVO_")));
  assert.ok(saved.DATABASE_URL === first.url);
  assert.equal(new URL(first.url).host, "127.0.0.1:55431");
  assert.equal(saved.APP_URL, "http://127.0.0.1:3100");
  assert.equal(saved.API_URL, "http://127.0.0.1:3101");
  assert.ok(saved.BETTER_AUTH_SECRET && saved.BETTER_AUTH_SECRET.length >= 32);
  assert.ok(saved.CREDENTIALS_KEY && saved.CREDENTIALS_KEY.length >= 32);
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
  const url = "postgresql://kipivo:pass%40word%3A%23%24@127.0.0.1:55432/kipivo";
  const first = localDatabase(file, {
    DATABASE_URL: url,
    APP_URL: "http://127.0.0.1:4100/",
    API_URL: "http://127.0.0.1:4101",
  });
  const saved = parseEnv(readFileSync(file, "utf8"));
  assert.equal(first.dbPort, "55432");
  assert.ok(first.password === "pass@word:#$");
  assert.ok(saved.DATABASE_URL === url);
  assert.equal(saved.DB_PORT, undefined);
  assert.equal(saved.APP_URL, "http://127.0.0.1:4100");
  assert.equal(saved.API_URL, "http://127.0.0.1:4101");
  assert.ok(localDatabase(file, {}).url === url);
  assert.throws(
    () => localDatabase(file, { DATABASE_URL: url.replace("55432", "55431") }),
    /do not match/,
  );
});

test("old local ports map to new URLs and invalid addresses cannot create a file", (t) => {
  const file = fixture(t);
  for (const env of [
    { APP_URL: "http://127.0.0.1:55431" },
    { API_URL: "http://localhost:3100" },
    { APP_URL: "http://127.0.0.1:4100\nOTHER=value" },
    { API_URL: "http://user:secret@127.0.0.1" },
  ]) {
    assert.throws(() => localDatabase(file, env), /APP_URL|API_URL/);
    assert.ok(!existsSync(file));
  }
  localDatabase(file, { WEB_PORT: "4100", API_PORT: "4101" });
  const saved = parseEnv(readFileSync(file, "utf8"));
  assert.equal(saved.APP_URL, "http://127.0.0.1:4100");
  assert.equal(saved.API_URL, "http://127.0.0.1:4101");
  assert.equal(saved.API_PORT, undefined);
  assert.equal(saved.WEB_PORT, undefined);
});

test("existing Compose files use only their saved URL and keep their secrets", (t) => {
  const file = fixture(t);
  const url = "postgresql://kipivo:fixture@127.0.0.1:55433/kipivo";
  for (const extra of ["", "DB_PORT=55555\nDB_PASSWORD=ignored\n", "KIPIVO_DB_PORT=55555\n"]) {
    const contents = extra + "DATABASE_URL=" + url + "\nKIPIVO_CREDENTIALS_KEY=keep-me\n";
    writeFileSync(file, contents);
    const db = localDatabase(file, { DB_PORT: "55555", DB_PASSWORD: "ignored" });
    assert.equal(db.dbPort, "55433");
    assert.ok(db.url === url && db.password === "fixture");
    assert.throws(
      () => localDatabase(file, { DATABASE_URL: url.replace("fixture", "other") }),
      /do not match/,
    );
    assert.ok(readFileSync(file, "utf8") === contents);
  }
});

test("saved Compose URLs respect the web and API ports on subsequent runs", (t) => {
  const file = fixture(t);
  const url = "postgres://kipivo:fixture@127.0.0.1:55434/kipivo";
  const contents = `DATABASE_URL=${url}\nAPI_PORT=55434\n`;
  writeFileSync(file, contents);
  assert.throws(() => localDatabase(file, {}), /must be different/);
  assert.throws(
    () => localDatabase(file, { WEB_PORT: "55434", API_PORT: "3201" }),
    /must be different/,
  );
  assert.ok(localDatabase(file, { API_PORT: "3201" }).url === url);
  assert.ok(readFileSync(file, "utf8") === contents);
});

test("setup refuses external or conflicting settings without changing the file", (t) => {
  const file = fixture(t);
  const external = "postgresql://db.example.com/live";
  assert.throws(() => localDatabase(file, { DATABASE_URL: external }), /do not match/);
  assert.ok(!existsSync(file));

  for (const original of [
    "CUSTOM_KEY=keep-me\n",
    "DATABASE_URL=" + external,
    "DB_PORT=55431\nDATABASE_URL=postgresql://kipivo:example@127.0.0.1:55431/other",
  ]) {
    writeFileSync(file, original);
    assert.throws(() => localDatabase(file, {}), /do not match/);
    assert.equal(readFileSync(file, "utf8"), original);
  }
});

test("setup never creates or reuses .env over an empty selection or a different development target", (t) => {
  const file = fixture(t);
  const contents = "DATABASE_URL=postgresql://kipivo:fixture@127.0.0.1:55433/kipivo\n";
  for (const saved of [false, true]) {
    if (saved) writeFileSync(file, contents);
    assert.throws(() => localDatabase(file, { DATABASE_URL: "" }), /DATABASE_URL/);
    for (const override of ["", "postgres://localhost/other"]) {
      writeFileSync(file + ".development.local", "DATABASE_URL=" + override);
      assert.throws(() => localDatabase(file, {}), /DATABASE_URL.*development/);
    }
    assert.equal(existsSync(file), saved);
    if (saved) assert.equal(readFileSync(file, "utf8"), contents);
  }
  writeFileSync(file + ".development.local", contents);
  assert.equal(localDatabase(file, {}).dbPort, "55433");
});

test("local setup rejects unsafe URLs before writing or exposing their credentials", (t) => {
  const file = fixture(t);
  const url = "postgresql://kipivo:private-value@127.0.0.1:55434/kipivo";
  for (const value of [
    url.replace("postgresql:", "https:"),
    url.replace("127.0.0.1", "db.example.com"),
    url.replace("kipivo:", "other:"),
    url.replace(/kipivo$/, "other"),
    url.replace("private-value", ""),
    url.replace("private-value", "private-value%0A"),
    url.replace("private-value", "private-value%00"),
    url.replace("private-value", "private-value%09"),
    url.replace("private-value", "private-value$WEB_PORT"),
    url.replace(":55434", ""),
    url.replace(":55434", ":055434"),
    url.replace("127.0.0.1", "127.1"),
    url.replace("/kipivo:private-value", "/kipivo:private-value@db.example.com"),
    url.replace("private-value", "private-value%ZZ"),
    url + "?host=db.example.com",
    url + "#fragment",
    url + "\nWEB_PORT=4000",
  ]) {
    assert.throws(
      () => localDatabase(file, { DATABASE_URL: value }),
      (error) =>
        error instanceof Error &&
        /DATABASE_URL/.test(error.message) &&
        !error.message.includes("private-value"),
    );
    assert.ok(!existsSync(file));
  }
});

test("invalid and conflicting ports cannot create a configuration", (t) => {
  const file = fixture(t);
  for (const value of ["0", "65536", "127.0.0.1:5432", "3100", "3101"]) {
    const url = "postgresql://kipivo:fixture@127.0.0.1:" + value + "/kipivo";
    assert.throws(() => localDatabase(file, { DATABASE_URL: url }), /DATABASE_URL|different/);
  }
  assert.ok(!existsSync(file));
});
