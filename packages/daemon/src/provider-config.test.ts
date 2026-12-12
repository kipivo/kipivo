import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ProviderRegistry } from "./provider-config.js";

test("compatible providers require a URL and pick up key changes between runs", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kipivo-providers-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const keys = new Map([
    ["provider.openai.api_key", "default"],
    ["provider.custom.one", "one"],
  ]);
  const registry = new ProviderRegistry(dir, (name) => keys.get(name));
  const profile = {
    name: "one",
    provider: "openai-compatible" as const,
    modelId: "local",
    secretKeyName: "provider.custom.one",
    priority: 1,
  };
  assert.throws(() => registry.saveProfiles([profile]), /base URL/);
  const baseUrl = "http://127.0.0.1:8000/v1";
  registry.saveProfiles([
    { ...profile, baseUrl },
    { ...profile, baseUrl, name: "two", secretKeyName: "provider.custom.two", priority: 10_000 },
  ]);
  const original = registry.getPoolSnapshot();
  assert.equal(original.selectProfile(0).name, "one");
  assert.equal(registry.getPoolSnapshot(), original);
  assert.equal(
    (await registry.testProfile("two", async () => assert.fail("missing key"))).ok,
    false,
  );
  keys.delete("provider.custom.one");
  keys.set("provider.custom.two", "two");
  const updated = registry.getPoolSnapshot();
  assert.equal(updated.selectProfile(0).name, "two");
  assert.equal(original.selectProfile(0).name, "one");
  assert.deepEqual(
    registry.listWithStatus().map((p) => p.hasApiKey),
    [false, true],
  );
  const result = await registry.testProfile("two", async (url, init) => {
    assert.equal(url, baseUrl + "/models");
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer two");
    return new Response("{}");
  });
  assert.equal(result.ok, true);
});
