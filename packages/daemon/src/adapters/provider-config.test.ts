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
    assert.equal(init?.method, "GET");
    return Response.json({ data: [{ id: "local" }] });
  });
  assert.equal(result.ok, true);
  assert.equal(result.catalog, "listed");
  for (const body of ["{}", "<html>login</html>", "x".repeat(4194305)]) {
    const invalid = await registry.testProfile("two", async () => new Response(body));
    assert.equal(invalid.ok, false);
    assert.equal(invalid.catalog, "invalid");
  }
  const missing = await registry.testProfile("two", async () =>
    Response.json({ data: [{ id: "local-v2" }] }),
  );
  assert.equal(missing.ok, false);
  assert.equal(missing.catalog, "missing");
  const error = await registry.testProfile(
    "two",
    async () => new Response("private response", { status: 403 }),
  );
  assert.equal(error.detail, "Provider returned HTTP 403");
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

test("removal only changes the selected profile and preserves the shared vault reference", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kipivo-remove-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const shared = {
    provider: "openai-compatible" as const,
    baseUrl: "https://example.test/v1",
    secretKeyName: "vault.shared",
  };
  const first = {
    ...shared,
    name: "One",
    modelId: "one",
    priority: 1,
    contextWindow: 8192,
    maxTokens: 1024,
  };
  const second = { ...shared, name: "Two", modelId: "two" };
  const registry = new ProviderRegistry(dir, () => "fixture-secret");
  registry.saveProfiles([first, second]);
  const target = { profileName: second.name, modelRevision: profileIdentity(second) };
  const snapshot = registry.getPoolSnapshot();
  assert.equal(
    registry.removeModel({ ...target, modelRevision: profileIdentity(first) }, () => false),
    "stale",
  );
  assert.equal(
    registry.removeModel(target, (name) => name === second.name),
    "in-use",
  );
  assert.equal(registry.getPoolSnapshot(), snapshot);
  assert.equal(
    registry.removeModel(target, () => false),
    "removed",
  );
  assert.equal(
    registry.removeModel(target, () => false),
    "stale",
  );
  assert.deepEqual(registry.listWithStatus(), [{ ...first, hasApiKey: true }]);
  assert.equal(registry.getPoolSnapshot().listProfiles().length, 1);
  assert.equal(snapshot.listProfiles().length, 2);
  const reopened = new ProviderRegistry(dir, () => undefined);
  assert.deepEqual(reopened.loadProfiles(), [first]);
  assert.equal(
    reopened.removeModel(
      { profileName: first.name, modelRevision: profileIdentity(first) },
      () => false,
    ),
    "last",
  );
  reopened.saveProfiles([first, second]);
  assert.equal(
    reopened.removeModel(target, () => false),
    "removed",
  );
});
