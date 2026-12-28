import assert from "node:assert/strict";
import { test } from "vitest";
import { deploymentVersion, versionResponse } from "./deployment.js";

test("the deployment fingerprint is stable, opaque and independent of secrets", async () => {
  const env = { RAILWAY_DEPLOYMENT_ID: "release-1", RAILWAY_GIT_COMMIT_SHA: "commit" };
  const response = versionResponse(env);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const version = deploymentVersion(env);
  assert.ok(version);
  assert.deepEqual(await response.json(), { version });
  assert.match(version, /^[\da-f]{20}$/);
  assert.equal(
    version,
    deploymentVersion({ ...env, RAILWAY_GIT_COMMIT_SHA: "other", CREDENTIALS_KEY: "unrelated" }),
  );
  assert.notEqual(version, deploymentVersion({ ...env, RAILWAY_DEPLOYMENT_ID: "release-2" }));
  assert.equal(deploymentVersion({}), null);
});
