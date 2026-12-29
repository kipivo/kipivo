import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, vi } from "vitest";
import { parse as parseYaml } from "yaml";
import { detectDesktopChanges, railwayWatchPaths } from "./ci-detect.js";

test("Railway watches Bun inputs and each service's actual Docker context", () => {
  const paths = railwayWatchPaths();
  const services = Object.keys(paths);
  const triggered = (file: string) =>
    services.filter((name) =>
      paths[name]?.some((pattern) => path.posix.matchesGlob(file, pattern)),
    );
  assert.deepEqual(services, ["api", "docs", "relay", "web"]);
  for (const name of services) {
    assert.deepEqual(triggered(`apps/${name}/src/index.ts`), [name]);
    assert.deepEqual(triggered(`docker/Dockerfile.${name}`), [name]);
    assert.ok(!paths[name]?.includes(`apps/${name}/package.json`));
  }
  for (const file of [
    "bun.lock",
    "bunfig.toml",
    "package.json",
    "tsconfig.json",
    ".dockerignore",
    "packages/config/src/env.ts",
    "packages/tsconfig/base.json",
  ]) {
    assert.deepEqual(triggered(file), services, file);
  }
  assert.deepEqual(triggered("packages/rpc/src/server.ts"), ["api", "web"]);
  assert.deepEqual(triggered("packages/ui/src/index.ts"), ["docs", "web"]);
  assert.deepEqual(triggered("packages/db/src/migrate.ts"), ["api"]);
  assert.deepEqual(triggered("packages/db/package.json"), ["api", "web"]);
  assert.deepEqual(triggered("packages/protocol/src/relay.ts"), ["api", "relay"]);
  assert.deepEqual(triggered("assets/brand/web/favicon.svg"), ["web"]);
  for (const locale of ["en", "zh-CN"]) {
    assert.deepEqual(triggered(`locales/${locale}/common.json`), ["web"]);
    assert.deepEqual(triggered(`locales/${locale}/web.json`), ["web"]);
    assert.deepEqual(triggered(`locales/${locale}/native.json`), []);
    assert.deepEqual(triggered(`locales/${locale}/desktop.json`), []);
  }
  for (const file of [
    "playwright.config.ts",
    "scripts/workspace/isolated-auth.test.ts",
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    "apps/desktop/main.go",
    "skills/example/SKILL.md",
  ]) {
    assert.deepEqual(triggered(file), [], file);
  }
});

test("Railway path detection rejects unrecognized inputs and ignores build stages", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "kipivo-watch-"));
  t.onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "docker/Dockerfile.example");
  mkdirSync(path.dirname(file));
  writeFileSync(`${file}.dockerignore`, "");
  writeFileSync(file, "COPY --from=build /out /app\n");
  assert.deepEqual(railwayWatchPaths(root), {
    example: ["docker/Dockerfile.example", "docker/Dockerfile.example.dockerignore"],
  });
  for (const line of ['COPY ["a", "/app/"]', "COPY *.js /app/", "ADD src /app/"]) {
    writeFileSync(file, line);
    assert.throws(() => railwayWatchPaths(root), /unsupported build input/);
  }
});

test("local and CI detection use the same command after installing its dependencies", () => {
  type Step = { run?: string; uses?: string; id?: string };
  type Job = { steps: Step[]; "runs-on": string; env: Record<string, string> };
  const workflow: { jobs: { check: Job; terminal: Job; windows: Job } } = parseYaml(
    readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8"),
  );
  const steps = workflow.jobs.check.steps;
  assert.equal(workflow.jobs.terminal["runs-on"], "ubuntu-24.04");
  assert.equal(workflow.jobs.terminal.env.CGO_ENABLED, "0");
  for (const job of [workflow.jobs.terminal, workflow.jobs.windows]) {
    const setup = job.steps.findIndex((step) => step.uses === "./.github/actions/setup-workspace");
    const test = job.steps.findIndex((step) => step.run?.includes("bun run cli terminal test"));
    assert.ok(
      setup >= 0 && test > setup,
      "install Bun, Node and workspace dependencies before the CLI fixture on " + job["runs-on"],
    );
  }
  assert.ok(
    workflow.jobs.terminal.steps.some((step) => step.run?.includes("bun run dev:cli --help")),
  );
  assert.ok(
    workflow.jobs.terminal.steps.some((step) =>
      step.run?.includes("bun run cli terminal test --turns 64"),
    ),
  );
  const setup = steps.findIndex((step) => step.uses === "./.github/actions/setup-workspace");
  const changes = steps.findIndex((step) => step.id === "changes");
  assert(setup >= 0 && setup < changes);
  assert.equal(steps[changes]?.run, 'bun run cli ci detect-desktop --base="$BASE" --github-output');
});

test("unavailable comparison bases retain desktop checks", () => {
  for (const base of ["", "0".repeat(40), "unknown-branch-for-kipivo-test"]) {
    assert.equal(detectDesktopChanges({ base }).desktop, true);
  }
});

test("desktop detection handles path moves, non-ASCII names and explicit revisions", (t) => {
  for (const key of [
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_COMMON_DIR",
    "GIT_OBJECT_DIRECTORY",
  ]) {
    vi.stubEnv(key, undefined);
  }
  const root = mkdtempSync(path.join(tmpdir(), "kipivo-ci-"));
  // Git integrations can finish writing metadata just after the last commit exits.
  t.onTestFinished(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
  git("init", "--quiet");
  function commit() {
    git("add", "-A");
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "-c",
      "core.hooksPath=disabled",
      "commit",
      "--no-gpg-sign",
      "-qm",
      "fixture",
    );
  }
  const file = (name: string) => {
    const target = path.join(root, name);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, "fixture");
  };
  file("README.md");
  commit();
  file("apps/web/routes.ts");
  commit();
  const changed = (head = "HEAD") => detectDesktopChanges({ root, base: head + "^", head }).desktop;
  assert.equal(changed(), false);
  file("apps/desktop/入口.ts");
  commit();
  assert.equal(changed(), true);
  renameSync(path.join(root, "apps/desktop/入口.ts"), path.join(root, "notes.md"));
  commit();
  assert.equal(changed(), true);
  assert.equal(changed("HEAD~2"), false);
  file("locales/en/web.json");
  commit();
  assert.equal(changed(), false);
  for (const name of [
    "locales/embed.go",
    "locales/en/desktop.json",
    "locales/zh-CN/common.json",
    "locales/zh-CN/native.json",
    "internal/corews/client.go",
    "crates/core/src/serve/rpc.rs",
    "crates/agent/src/provider.rs",
    "crates/cli/src/chat.rs",
    "docs/cli.md",
    "scripts/terminal/smoke.ts",
    "crates/git/src/lib.rs",
    "crates/analysis/src/index/mod.rs",
    "crates/security/src/paths.rs",
    "packages/config/src/services.ts",
    "scripts/cli.ts",
    "scripts/workspace/check.ts",
    "tsconfig.json",
    "vitest.config.ts",
    "go.mod",
    "Cargo.lock",
  ]) {
    file(name);
    commit();
    assert.equal(changed(), true, name);
  }
}, 15_000);
