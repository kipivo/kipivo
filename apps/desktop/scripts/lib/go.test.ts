import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import manifest from "../../package.json" with { type: "json" };
import {
  GoPurpose,
  planBindings,
  planRelease,
  planGo,
  runGo,
  spawnGo,
  waitForGoProcess,
} from "./go.js";
import { DEFAULT_RELEASE_ORIGIN } from "./release-site.js";
import { resolveDesktopTarget } from "./target.js";

const arm64 = resolveDesktopTarget("darwin", "arm64");
const x64 = resolveDesktopTarget("darwin", "x64");

test.skipIf(process.platform !== "darwin")(
  "Go ignores persisted flags and an unrelated parent workspace",
  async () => {
    const home = await mkdtemp(join(tmpdir(), "kipivo-go-home-"));
    try {
      const config = join(home, "Library", "Application Support", "go");
      const cwd = join(home, "app");
      await mkdir(config, { recursive: true });
      await mkdir(cwd);
      await writeFile(join(config, "env"), "GOFLAGS=-gcflags=all=-N\nGOEXPERIMENT=arenas\n");
      await writeFile(join(home, "go.work"), "go 1.27.3\nuse ./unrelated\n");
      await writeFile(join(cwd, "go.mod"), "module example.test/fixture\n\ngo 1.27.3\n");
      await writeFile(join(cwd, "main.go"), "package main\nfunc main() {}\n");
      const baseEnv = { PATH: process.env.PATH, HOME: home, GOPROXY: "off" };
      const inspect = planGo({
        purpose: GoPurpose.INSPECT,
        baseEnv,
        args: ["env", "-json", "GOFLAGS", "GOEXPERIMENT", "GOWORK"],
      });
      assert.deepEqual(JSON.parse(runGo(inspect, { cwd, capture: true })), {
        GOFLAGS: "",
        GOEXPERIMENT: "",
        GOWORK: "off",
      });
      const list = planGo({ purpose: GoPurpose.CHECK, baseEnv, args: ["list", "."] });
      assert.equal(runGo(list, { cwd, capture: true }).trim(), "example.test/fixture");
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  },
  30000,
);

test("planGo configures trimpath and buildvcs per purpose without leaking host flags", () => {
  const baseEnv = {
    PATH: "/usr/bin",
    GOOS: "linux",
    GOARCH: "386",
    CGO_ENABLED: "1",
    GOFLAGS: "-trimpath -race",
    MYGO_GENERATE: "/tmp/ambient.ts",
  };

  const dev = planGo({
    target: arm64,
    purpose: GoPurpose.DEV,
    args: ["run", "-ldflags", "-X main.devPort=1234", "."],
    baseEnv,
  });
  assert.deepEqual(dev.args, [
    "run",
    "-trimpath",
    "-buildvcs=false",
    "-ldflags",
    `-X main.devPort=1234 -X main.appVersion=${manifest.version}`,
    ".",
  ]);
  const host = planGo({ target: arm64, purpose: GoPurpose.DEV, args: ["run", "."] });
  assert.ok(host.args.includes(`-X main.appVersion=${manifest.version}`));
  assert.equal(dev.env.MYGO_GENERATE, "");
  assert.equal(dev.env.GOFLAGS, "");
  assert.equal(dev.env.CGO_ENABLED, "0");

  const release = planGo({
    target: x64,
    purpose: GoPurpose.RELEASE,
    args: ["build", "-o", "My App", "."],
    baseEnv,
  });
  assert.deepEqual(release.args, [
    "build",
    "-trimpath",
    "-buildvcs=false",
    "-ldflags",
    `-s -w -X github.com/egoist/mygo.production=1 -X main.appVersion=${manifest.version} -X kipivo/internal/host.packagedSite=${DEFAULT_RELEASE_ORIGIN}`,
    "-o",
    "My App",
    ".",
  ]);
  assert.equal(release.env.GOARCH, "amd64");
  assert.equal(release.env.GOAMD64, "v1");

  const generate = planGo({
    target: arm64,
    purpose: GoPurpose.GENERATE,
    args: ["run", "."],
    extraEnv: { MYGO_GENERATE: "src/bindings.gen.ts" },
    baseEnv,
  });
  assert.deepEqual(generate.args, ["run", "-trimpath=false", "-buildvcs=false", "."]);
  assert.equal(generate.env.MYGO_GENERATE, "src/bindings.gen.ts");

  const inspect = planGo({
    target: arm64,
    purpose: GoPurpose.INSPECT,
    args: ["version", "-m", "-json", "bin"],
    baseEnv,
  });
  assert.deepEqual(inspect.args, ["version", "-m", "-json", "bin"]);
  assert.equal(inspect.env.GOTOOLCHAIN, "local");
});

test("release builds cannot replace the entry point or append compiler or linker flags", () => {
  for (const rest of [
    ["-o", "bin", "./cmd/bridgeprobe"],
    ["-gcflags=all=-N", "-o", "bin", "."],
    ["-o", "bin", "-ldflags=-s", "."],
    ["-o", "bin", "-trimpath=false", "."],
  ]) {
    assert.throws(
      () => planGo({ target: arm64, purpose: GoPurpose.RELEASE, args: ["build", ...rest] }),
      /Release builds require/,
    );
  }
});

test("planGo rejects disallowed subcommands and invalid MYGO_GENERATE usage", () => {
  assert.throws(
    () =>
      planGo({
        target: arm64,
        purpose: GoPurpose.GENERATE,
        args: ["run", "."],
        baseEnv: { MYGO_GENERATE: "src/bindings.gen.ts" },
      }),
    /extraEnv\.MYGO_GENERATE/,
  );

  assert.throws(
    () =>
      planGo({
        target: arm64,
        purpose: GoPurpose.GENERATE,
        args: ["build", "."],
        extraEnv: { MYGO_GENERATE: "src/bindings.gen.ts" },
      }),
    /not allowed/,
  );

  assert.throws(
    () =>
      planGo({
        target: arm64,
        purpose: GoPurpose.CHECK,
        args: ["build", "."],
        extraEnv: { MYGO_GENERATE: "src/bindings.gen.ts" },
      }),
    /MYGO_GENERATE/,
  );

  assert.throws(
    () =>
      planGo({
        target: arm64,
        purpose: GoPurpose.RELEASE,
        args: ["run", "."],
      }),
    /not allowed/,
  );

  assert.throws(
    () =>
      planGo({
        target: arm64,
        purpose: GoPurpose.INSPECT,
        args: ["build", "."],
      }),
    /not allowed/,
  );
});

test("runGo and spawnGo deliver planned args and sanitized env and surface failures", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kipivo-go-lib-"));
  const fakeGo = join(dir, "go");
  await writeFile(
    fakeGo,
    `#!${process.execPath}
const mode = process.argv[process.argv.length - 1];
if (mode === "fail") {
  process.stderr.write("synthetic failure\\n");
  process.exit(7);
}
if (mode === "signal") {
  process.kill(process.pid, "SIGTERM");
  setTimeout(() => {}, 5000);
} else {
  process.stdout.write(JSON.stringify({
    argv: process.argv.slice(2),
    env: {
      GOOS: process.env.GOOS,
      GOARCH: process.env.GOARCH,
      CGO_ENABLED: process.env.CGO_ENABLED,
      GOARM64: process.env.GOARM64,
      GOFLAGS: process.env.GOFLAGS,
      GOENV: process.env.GOENV,
      GOWORK: process.env.GOWORK,
      GOTOOLCHAIN: process.env.GOTOOLCHAIN,
      MYGO_GENERATE: process.env.MYGO_GENERATE,
      LEAKED: process.env.LEAKED ?? null,
    },
  }));
}
`,
  );
  await chmod(fakeGo, 0o755);

  try {
    const plan = planGo({
      target: arm64,
      purpose: GoPurpose.CHECK,
      args: ["list", "."],
      baseEnv: {
        PATH: dir,
        GOOS: "linux",
        CGO_ENABLED: "1",
        GOFLAGS: "-race",
        LEAKED: "secret",
      },
    });
    const observed = JSON.parse(runGo(plan, { capture: true }));
    assert.deepEqual(observed.argv, ["list", "-trimpath", "-buildvcs=false", "."]);
    assert.deepEqual(observed.env, {
      GOOS: "darwin",
      GOARCH: "arm64",
      CGO_ENABLED: "0",
      GOARM64: "v8.0",
      GOFLAGS: "",
      GOENV: "off",
      GOWORK: "off",
      GOTOOLCHAIN: "local",
      MYGO_GENERATE: "",
      LEAKED: null,
    });

    const failPlan = planGo({
      target: arm64,
      purpose: GoPurpose.CHECK,
      args: ["vet", "fail"],
      baseEnv: { PATH: dir },
    });
    assert.throws(
      () => runGo(failPlan, { capture: true }),
      /go vet failed \(7\): synthetic failure/,
    );

    const signalPlan = planGo({
      target: arm64,
      purpose: GoPurpose.CHECK,
      args: ["vet", "signal"],
      baseEnv: { PATH: dir },
    });
    assert.throws(() => runGo(signalPlan, { capture: true }), /go vet failed \(SIGTERM\)/);

    const missingPlan = planGo({
      target: arm64,
      purpose: GoPurpose.CHECK,
      args: ["vet", "."],
      baseEnv: { PATH: join(dir, "missing") },
    });
    assert.throws(() => runGo(missingPlan, { capture: true }), { code: "ENOENT" });

    const spawned = spawnGo(plan, { stdio: "ignore" });
    assert.deepEqual(await waitForGoProcess(spawned), [0, null]);

    const missingProc = spawnGo(missingPlan, { stdio: "ignore" });
    await assert.rejects(() => waitForGoProcess(missingProc), { code: "ENOENT" });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("task constructors retain Go defaults and reject caller overrides", () => {
  assert.equal(
    planBindings({ target: arm64, output: "bindings.ts" }).env.MYGO_GENERATE,
    "bindings.ts",
  );
  const release = planRelease({ target: arm64, output: "host" });
  assert.deepEqual(release.args.slice(-3), ["-o", "host", "."]);
  for (const flag of ["-trimpath=false", "--buildvcs=true", "-buildvcs"]) {
    assert.throws(
      () => planGo({ target: arm64, purpose: GoPurpose.DEV, args: ["run", flag, "."] }),
      /shared build flags/,
    );
  }
});
