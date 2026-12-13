import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { profileIdentity, ProviderRegistry } from "./provider-config.js";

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

test("an extra model follows the same endpoint and vault entry without copying the secret or changing the default", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kipivo-models-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let key: string | undefined = "sample-test-credential";
  const registry = new ProviderRegistry(dir, (name) => (name === "vault.shared" ? key : undefined));
  const original = {
    name: "Service",
    modelId: "primary",
    baseUrl: "https://provider.example/v1",
    provider: "openai-compatible" as const,
    secretKeyName: "vault.shared",
    maxTokens: 4096,
  };
  registry.saveProfiles([original]);
  const source = { profileName: original.name, modelRevision: profileIdentity(original) };
  const extra = { ...source, modelId: "model-b", name: "Second" };
  const ids = await registry.availableModels(source, async (url, init) => {
    assert.equal(url, original.baseUrl + "/models");
    assert.equal(init?.redirect, "error");
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer " + key);
    return Response.json({
      data: [
        { id: "model-b" },
        { id: "org/model-a", other: key },
        { id: "model-b" },
        { id: key },
        { id: "bad\nname" },
      ],
    });
  });
  assert.deepEqual(ids, ["model-b", "org/model-a"]);
  assert.deepEqual(await registry.availableModels(source, async () => new Response("n/a")), []);
  assert.equal(registry.addModel(extra), "added");
  assert.equal(registry.addModel({ ...extra, name: "duplicate" }), "duplicate");
  assert.equal(registry.addModel({ ...extra, modelId: "third" }), "duplicate");
  const [a, b] = registry.loadProfiles();
  assert.deepEqual(a, original);
  assert.equal(b?.baseUrl, original.baseUrl);
  assert.equal(b?.provider, original.provider);
  assert.equal(b?.secretKeyName, original.secretKeyName);
  assert.equal(b?.maxTokens, undefined);
  assert.equal(registry.getPoolSnapshot().selectProfile(0).name, original.name);
  assert.equal(fs.readFileSync(path.join(dir, "providers.json"), "utf8").includes(key), false);
  key = "rotated-test-credential";
  assert.ok(registry.loadProfiles().every((p) => registry.resolveApiKeyForProfile(p) === key));
  key = undefined;
  assert.deepEqual(
    registry.listWithStatus().map((p) => p.hasApiKey),
    [false, false],
  );
  assert.equal(registry.addModel({ ...extra, name: "other", modelId: "other" }), "stale");
  key = "rotated-test-credential";
  registry.saveProfiles([{ ...original, baseUrl: "https://other.example/v1" }]);
  assert.equal(registry.addModel(extra), "stale");
  let called = false;
  assert.deepEqual(
    await registry.availableModels(source, async () => {
      called = true;
      return Response.json({});
    }),
    [],
  );
  assert.equal(called, false);
  assert.equal(registry.loadProfiles().length, 1);
});
