import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import { planRelease } from "./go.js";
import { DEFAULT_RELEASE_ORIGIN, developmentEnv, readReleaseSite } from "./release-site.js";
import { resolveDesktopTarget } from "./target.js";

const target = resolveDesktopTarget("darwin", "arm64");

test("development shares the local web origin without loading other checkout values", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kipivo-dev-site-"));
  t.onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, ".env");
  const env = { PATH: "/bin" };
  await writeFile(
    file,
    "APP_URL=http://127.0.0.1:4010/\nCREDENTIALS_KEY=unrelated\nAPI_URL=http://127.0.0.1:4011\n",
  );
  assert.deepEqual(developmentEnv({ file, env }), { ...env, APP_URL: "http://127.0.0.1:4010" });
  assert.equal(
    developmentEnv({ file, env: { APP_URL: "https://custom.test" } }).APP_URL,
    "https://custom.test",
  );
  await writeFile(file, "WEB_PORT=4100\n");
  assert.equal(developmentEnv({ file, env }).APP_URL, "http://127.0.0.1:4100");
  await writeFile(file, "WEB_SEARCH_ENABLED=false\nCREDENTIALS_KEY=unrelated\n");
  assert.equal(developmentEnv({ file, env }).WEB_SEARCH_ENABLED, "false");
  assert.equal(
    developmentEnv({ file, env: { WEB_SEARCH_ENABLED: "true" } }).WEB_SEARCH_ENABLED,
    "true",
  );
  assert.ok(!("CREDENTIALS_KEY" in developmentEnv({ file, env })));
});

test("only the public origin reaches the release linker and the shell takes precedence", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kipivo-release-site-"));
  t.onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, ".env");
  const env = {};
  const unrelated = "KIPIVO_PRIVATE_TEST_VALUE=unrelated-fixture\n";
  assert.equal(readReleaseSite({ file, env }), DEFAULT_RELEASE_ORIGIN);
  await writeFile(file, unrelated);
  assert.equal(readReleaseSite({ file, env }), DEFAULT_RELEASE_ORIGIN);
  await writeFile(file, unrelated + 'APP_URL="https://SignIn.Example.test:8443/" # desktop\n');
  const webOrigin = readReleaseSite({ file, env });
  assert.equal(webOrigin, "https://signin.example.test:8443");
  const plan = planRelease({ target, output: "app", webOrigin });
  assert.ok(
    plan.args.some((arg) => arg.endsWith("-X kipivo/internal/host.packagedSite=" + webOrigin)),
  );
  assert.ok(!plan.args.join(" ").includes("unrelated-fixture"));
  assert.equal(plan.env.KIPIVO_PRIVATE_TEST_VALUE, undefined);
  assert.deepEqual(env, {});
  assert.equal(
    readReleaseSite({ file, env: { APP_URL: "https://ci.example.test:443/" } }),
    "https://ci.example.test",
  );
  for (const local of ["http://localhost:3100", "http://127.0.0.1:4400", "https://[::1]:4100"]) {
    await writeFile(file, `APP_URL=${local}\n`);
    assert.equal(readReleaseSite({ file, env }), DEFAULT_RELEASE_ORIGIN);
    assert.equal(readReleaseSite({ file, env: { APP_URL: local } }), DEFAULT_RELEASE_ORIGIN);
    assert.equal(
      readReleaseSite({ file, env: { APP_URL: "https://ci.example.test" } }),
      "https://ci.example.test",
    );
  }
  await writeFile(file, "APP_URL=http://bad.example.test\n");
  assert.throws(() => readReleaseSite({ file, env }), /APP_URL/);
  assert.throws(
    () => readReleaseSite({ file, env: { APP_URL: "http://localhost:3100" } }),
    /APP_URL/,
  );
});

test("reject unsafe or malformed origins before building and keep input out of errors", () => {
  for (const webOrigin of [
    "",
    "http://example.test",
    "https://localhost:3100",
    "https://127.0.0.1",
    "https://user:private@example.test",
    "https://example.test/login",
    "https://example.test/..",
    "https://example.test?private",
    "https://example.test#private",
    "https://bad..test",
    "https://-bad.test",
    "https://example.test:0",
    "https://example.test:65536",
    "https://example.test -X main.devPort=1234",
  ]) {
    assert.throws(
      () => planRelease({ target, output: "app", webOrigin }),
      (error) =>
        error instanceof Error &&
        error.message.startsWith("APP_URL") &&
        !error.message.includes("private"),
    );
  }
});
