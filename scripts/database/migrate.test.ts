import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { type TestContext, test, vi } from "vitest";
import { migrationTarget } from "./migrate.js";

const checkout = resolve(import.meta.dirname, "../..");
const url = "postgresql://kipivo:fixture-only@127.0.0.1:55432/kipivo_test";
const other = "postgresql://127.0.0.1:55433/other";

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "kipivo-migration-"));
  vi.stubEnv("DATABASE_URL", undefined);
  vi.stubEnv("DB_TARGET", undefined);
  t.onTestFinished(() => {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });
  return root;
}

test("implicit migrations require a root target matching the effective development database", (t) => {
  const root = fixture(t);
  const file = join(root, ".env");
  const select = () => migrationTarget(root);
  assert.throws(select, /DATABASE_URL/);
  writeFileSync(file + ".local", "DATABASE_URL=" + url);
  assert.throws(select, /DATABASE_URL.*development/);
  writeFileSync(file, "DATABASE_URL=" + url);
  assert.equal(select(), url);
  for (const suffix of [".local", ".development", ".development.local"]) {
    for (const value of ["", other]) {
      writeFileSync(file + suffix, "DATABASE_URL=" + value);
      assert.throws(select, /DATABASE_URL.*development/);
    }
  }
  writeFileSync(file + ".development.local", "DB_TARGET=" + url + "\nDATABASE_URL=$DB_TARGET");
  assert.equal(select(), url);
});

test("an exported migration target wins and an explicit empty or invalid value never falls back", (t) => {
  const root = fixture(t);
  writeFileSync(join(root, ".env"), "DATABASE_URL=" + other);
  vi.stubEnv("DATABASE_URL", url);
  assert.equal(migrationTarget(root), url);
  for (const value of ["", " ", "https://fixture-only@example.test", "postgres:///kipivo"]) {
    vi.stubEnv("DATABASE_URL", value);
    assert.throws(
      () => migrationTarget(root),
      (e) =>
        e instanceof Error && /DATABASE_URL/.test(e.message) && !e.message.includes("fixture-only"),
    );
  }
});

test(
  "Bun aliases and the CLI check the target before invoking the isolated migration entry",
  { timeout: 30_000 },
  (t) => {
    const root = fixture(t);
    for (const file of [
      "package.json",
      "packages/db/package.json",
      "packages/db/src/migrate.ts",
      "scripts/cli.ts",
      "scripts/database/migrate.ts",
      "scripts/workspace/check.ts",
      "scripts/workspace/doctor-env.ts",
      "scripts/workspace/private-env.ts",
      "scripts/workspace/start.ts",
      "scripts/workspace/typescript.ts",
    ]) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      copyFileSync(join(checkout, file), join(root, file));
    }
    symlinkSync(join(checkout, "node_modules"), join(root, "node_modules"), "junction");
    // Linked workspace packages also need the resolver scoped to their original checkout.
    const resolver = pathToFileURL(join(checkout, "scripts/workspace/typescript.ts")).href;
    // Run the real entry point with a fake client and no SQL or database driver.
    symlinkSync(
      join(checkout, "packages/db/node_modules"),
      join(root, "packages/db/node_modules"),
      "junction",
    );
    writeFileSync(
      join(root, "packages/db/src/migrations.js"),
      "export const migrationsFolder = 'fixture';",
    );
    writeFileSync(
      join(root, "packages/db/src/index.js"),
      `
    export { databaseEnv } from "@kipivo/config/database";
    export function openDatabase(url) {
      if (url !== process.env.EXPECTED_URL || process.env.EXTRA_FILE_SETTING)
        throw new Error("Unexpected migration environment");
      return { migrate() { console.log("matched fixture"); }, close() {} };
    }
  `,
    );
    writeFileSync(join(root, "packages/db/.env"), "DATABASE_URL=" + other);
    writeFileSync(join(root, ".env"), "DATABASE_URL=" + url + "\nEXTRA_FILE_SETTING=yes");
    writeFileSync(join(root, ".env.local"), "DATABASE_URL=" + other);
    function run(args: string[], target?: string) {
      const { PATH, SystemRoot, PATHEXT } = process.env;
      const result = spawnSync("bun", args, {
        cwd: root,
        env: {
          PATH,
          SystemRoot,
          PATHEXT,
          HOME: root,
          NODE_OPTIONS: "--import=" + resolver,
          DEBUG: "vite:env",
          DATABASE_URL: target,
          EXPECTED_URL: target ?? url,
        },
        encoding: "utf8",
      });
      assert.ifError(result.error);
      const output = result.stdout + result.stderr;
      assert.ok(!output.includes("fixture-only") && !output.includes(other));
      return { code: result.status, output };
    }
    const migrate = ["run", "db:migrate"];
    const pkg = ["run", "--filter", "@kipivo/db", "db:migrate"];
    const cli = ["run", "cli", "db", "migrate"];
    const diagnostic = run(["run", "cli", "doctor", "env", "--service", "api", "--json"]);
    assert.match(diagnostic.output, /"source": ".env.local"/);
    for (const args of [migrate, pkg, cli]) {
      const blocked = run(args);
      assert.notEqual(blocked.code, 0);
      assert.match(blocked.output, /DATABASE_URL.*development/);
      assert.doesNotMatch(blocked.output, /matched fixture/);
    }
    assert.notEqual(run(migrate, "").code, 0);
    assert.notEqual(run([...cli, "--dry-run"], other).code, 0);
    assert.match(run(["scripts/cli.ts", "db", "migrate"]).output, /--no-env-file/);
    assert.match(run(["packages/db/src/migrate.ts"]).output, /--no-env-file/);
    const explicit = run(migrate, "postgresql://127.0.0.1:55434/explicit_test");
    assert.equal(explicit.code, 0, explicit.output);
    assert.match(explicit.output, /matched fixture/);
    // The API image ships the bundled entry point without the workspace CLI or dotenv files.
    const bundle = run([
      "--no-env-file",
      "build",
      "packages/db/src/migrate.ts",
      "--target=bun",
      "--minify",
      "--outfile=migrate.mjs",
    ]);
    assert.equal(bundle.code, 0, bundle.output);
    const deploy = ["--no-env-file", "migrate.mjs"];
    assert.notEqual(run(deploy).code, 0);
    assert.match(run(deploy, other).output, /matched fixture/);
    rmSync(join(root, ".env.local"));
    const selected = run(pkg);
    assert.equal(selected.code, 0, selected.output);
    assert.match(selected.output, /matched fixture/);
  },
);
