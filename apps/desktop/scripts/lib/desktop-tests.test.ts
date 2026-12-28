import assert from "node:assert/strict";
import { test } from "vitest";
import { planDesktopTests } from "./desktop-tests.js";
import { GoPurpose } from "./go.js";
import { resolveDesktopTarget } from "./target.js";

test("planDesktopTests schedules workflow and isolated-browser suites in order with bundle env", () => {
  const target = resolveDesktopTarget("darwin", "arm64");
  const [documents, recovery, native, search, ...plans] = planDesktopTests({
    target,
    extraEnv: { TEST_BUNDLE: "/tmp/Kipivo.app" },
    baseEnv: { PATH: "/usr/bin", CGO_ENABLED: "1", GOFLAGS: "-race" },
  });

  assert.equal(documents.args.at(-1), "^TestProjectDocuments$");
  assert.equal(documents.env.CGO_ENABLED, "0");
  assert.equal(documents.env.TEST_BUNDLE, "/tmp/Kipivo.app");
  assert.equal(recovery.args.at(-1), "^TestDocumentRecovery$");
  assert.equal(recovery.env.CGO_ENABLED, "0");
  assert.equal(recovery.env.TEST_BUNDLE, documents.env.TEST_BUNDLE);
  assert.equal(native.args.at(-1), "^TestNativeConnection$");
  assert.equal(native.env.CGO_ENABLED, "0");
  assert.equal(native.env.TEST_BUNDLE, documents.env.TEST_BUNDLE);
  assert.equal(search.args.at(-1), "^TestWebSearchWorkflow$");
  assert.equal(search.env.CGO_ENABLED, "0");
  assert.equal(search.env.TEST_BUNDLE, documents.env.TEST_BUNDLE);
  assert.equal(plans.length, 2);
  assert.equal(plans[0].purpose, GoPurpose.TEST);
  assert.deepEqual(plans[0].args, [
    "test",
    "-trimpath",
    "-buildvcs=false",
    "-tags=e2e",
    "-count=1",
    "-timeout=100s",
    ".",
    "-run",
    "^TestDesktopWorkflow$",
  ]);
  assert.equal(plans[0].env.TEST_BUNDLE, "/tmp/Kipivo.app");
  assert.equal(plans[0].env.CGO_ENABLED, "0");
  assert.equal(plans[0].env.GOFLAGS, "");

  assert.equal(plans[1].purpose, GoPurpose.TEST);
  assert.deepEqual(plans[1].args, [
    "test",
    "-trimpath",
    "-buildvcs=false",
    "-tags=e2e",
    "-count=1",
    "-timeout=70s",
    "kipivo/internal/host",
    "-run",
    "^TestIsolatedBrowser$",
  ]);
  assert.equal(plans[1].env.TEST_BUNDLE, "/tmp/Kipivo.app");
});
