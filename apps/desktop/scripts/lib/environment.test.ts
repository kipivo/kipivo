import assert from "node:assert/strict";
import { test } from "vitest";
import { buildToolchainEnv, GoPurpose } from "./environment.js";
import { resolveDesktopTarget } from "./target.js";

const arm64 = resolveDesktopTarget("darwin", "arm64");
const x64 = resolveDesktopTarget("darwin", "x64");

test("buildToolchainEnv strips ambient pollution and locks target variables", () => {
  const base = {
    PATH: "/usr/bin:/bin",
    HOME: "/Users/tester",
    GOPROXY: "https://proxy.golang.org,direct",
    GOCACHE: "/tmp/gocache",
    HTTPS_PROXY: "http://127.0.0.1:8080",
    GOOS: "linux",
    GOARCH: "386",
    CGO_ENABLED: "1",
    GOARM64: "v8.2",
    GOAMD64: "v3",
    GOFLAGS: "-race -tags=evil",
    GOENV: "/tmp/custom-go-env",
    GOWORK: "/tmp/go.work",
    GOEXPERIMENT: "arenas",
    GOTOOLCHAIN: "auto",
    MYGO_GENERATE: "/tmp/evil.ts",
    UNRELATED_SECRET: "do-not-leak",
    TEST_BUNDLE: "/tmp/stray.app",
  };

  const env = buildToolchainEnv(arm64, { purpose: GoPurpose.RELEASE, base });
  assert.equal(Object.isFrozen(env), true);
  assert.deepEqual(env, {
    PATH: "/usr/bin:/bin",
    HOME: "/Users/tester",
    GOPROXY: "https://proxy.golang.org,direct",
    GOCACHE: "/tmp/gocache",
    HTTPS_PROXY: "http://127.0.0.1:8080",
    CGO_ENABLED: "0",
    GOOS: "darwin",
    GOARCH: "arm64",
    GOARM64: "v8.0",
    GOENV: "off",
    GOWORK: "off",
    GOFLAGS: "",
    GOEXPERIMENT: "",
    GOTOOLCHAIN: "local",
    MYGO_GENERATE: "",
  });
});

test("buildToolchainEnv locks GOAMD64=v1 for x64 and clears GOARM64", () => {
  const env = buildToolchainEnv(x64, {
    purpose: GoPurpose.RELEASE,
    base: { PATH: "/usr/bin", GOARM64: "v8.2", GOAMD64: "v4" },
  });
  assert.equal(env.GOARCH, "amd64");
  assert.equal(env.GOAMD64, "v1");
  assert.equal(env.GOARM64, undefined);
});

test("buildToolchainEnv passes runtime keys only for dev and test purposes", () => {
  const base = {
    PATH: "/usr/bin",
    SHELL: "/bin/zsh",
    APP_URL: "http://127.0.0.1:3100",
    WEB_SEARCH_ENABLED: "false",
    CODEX_BIN: "/opt/tool/codex",
    PI_BIN: "/opt/tool/pi",
    ACP_BIN: "/opt/tool/acp",
    UI_SHOTS: "1",
    CREDENTIALS_KEY: "api-only",
    TEST_CODEX: "/opt/codex",
    TEST_PI: "/opt/pi",
    TEST_BUNDLE: "/tmp/other.app",
    TEST_UI: "/tmp/other-ui",
    TEST_REFERENCE: "/tmp/other-reference",
  };

  const checkEnv = buildToolchainEnv(arm64, { purpose: GoPurpose.CHECK, base });
  assert.equal(checkEnv.SHELL, undefined);
  assert.equal(checkEnv.APP_URL, undefined);
  assert.equal(checkEnv.WEB_SEARCH_ENABLED, undefined);
  assert.equal(checkEnv.TEST_CODEX, undefined);

  const devEnv = buildToolchainEnv(arm64, { purpose: GoPurpose.DEV, base });
  assert.equal(devEnv.SHELL, "/bin/zsh");
  assert.equal(devEnv.APP_URL, "http://127.0.0.1:3100");
  assert.equal(devEnv.WEB_SEARCH_ENABLED, "false");
  assert.equal(devEnv.TEST_CODEX, undefined);
  assert.equal(devEnv.UI_SHOTS, undefined);

  const testEnv = buildToolchainEnv(arm64, {
    purpose: GoPurpose.TEST,
    base,
    extra: { TEST_REFERENCE: "../.." },
  });
  assert.equal(testEnv.SHELL, "/bin/zsh");
  assert.equal(testEnv.APP_URL, "http://127.0.0.1:3100");
  assert.equal(testEnv.TEST_CODEX, "/opt/codex");
  assert.equal(testEnv.TEST_PI, "/opt/pi");
  assert.equal(testEnv.UI_SHOTS, "1");
  for (const name of ["ACP_BIN", "CODEX_BIN", "PI_BIN"] as const) {
    assert.equal(devEnv[name], base[name]);
    assert.equal(testEnv[name], base[name]);
    assert.equal(checkEnv[name], undefined);
    assert.equal(buildToolchainEnv(arm64, { purpose: GoPurpose.RELEASE, base })[name], undefined);
  }
  for (const env of [devEnv, testEnv, checkEnv]) assert.equal(env.CREDENTIALS_KEY, undefined);
  assert.equal(testEnv.TEST_REFERENCE, "../..");
  assert.equal(testEnv.TEST_UI, undefined);
  assert.equal(testEnv.TEST_BUNDLE, undefined);
});

test("buildToolchainEnv rejects overriding locked toolchain variables or misusing MYGO_GENERATE", () => {
  for (const purpose of Object.values(GoPurpose)) {
    for (const key of [
      "CGO_ENABLED",
      "GOOS",
      "GOARCH",
      "GOARM64",
      "GOAMD64",
      "GOFLAGS",
      "GOEXPERIMENT",
      "GOTOOLCHAIN",
      "GOENV",
      "GOWORK",
      "GOROOT",
      "PATH",
      "UNRELATED_SECRET",
    ]) {
      assert.throws(
        () => buildToolchainEnv(arm64, { purpose, extra: { [key]: "override" } }),
        /cannot set/,
      );
    }
    if (purpose !== GoPurpose.TEST) {
      assert.throws(
        () => buildToolchainEnv(arm64, { purpose, extra: { TEST_BUNDLE: "/tmp/other.app" } }),
        /cannot set/,
      );
    }
  }

  for (const purpose of [
    GoPurpose.DEV,
    GoPurpose.ICON,
    GoPurpose.CHECK,
    GoPurpose.TEST,
    GoPurpose.RELEASE,
    GoPurpose.INSPECT,
  ]) {
    assert.throws(
      () =>
        buildToolchainEnv(arm64, {
          purpose,
          extra: { MYGO_GENERATE: "src/bindings.gen.ts" },
        }),
      /MYGO_GENERATE/,
    );
  }

  const genEnv = buildToolchainEnv(arm64, {
    purpose: GoPurpose.GENERATE,
    extra: { MYGO_GENERATE: "src/bindings.gen.ts" },
    base: {},
  });
  assert.equal(genEnv.MYGO_GENERATE, "src/bindings.gen.ts");
});
