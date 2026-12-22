import assert from "node:assert/strict";
import { test } from "vitest";
import ipc from "../../../contracts/ipc.json" with { type: "json" };
import {
  catalogModels,
  defaultModel,
  matchesModel,
  modelKey,
  providerName,
  selectModel,
  sourceKey,
} from "./models.js";

test("the picker uses visible models in priority order and only supported controls", () => {
  const row = {
    slug: "gpt-example",
    display_name: "GPT-Example",
    visibility: "list",
    priority: 1,
    default_reasoning_level: "medium",
    supported_reasoning_levels: ["low", "medium", "future", "medium", "xhigh"].map((effort) => ({
      effort,
    })),
    additional_speed_tiers: ["fast"],
  };
  const models = catalogModels({
    models: [
      {
        ...row,
        priority: 2,
        slug: "gpt-test",
        display_name: "GPT-Test-Codex",
        additional_speed_tiers: [],
        default_reasoning_level: "future",
      },
      { ...row, slug: "hidden", visibility: "hide" },
      { ...row, slug: "--not-a-model" },
      row,
      row,
    ],
  });
  assert.deepEqual(
    models.map((model) => model.name),
    ["GPT-Example", "GPT-Test"],
  );
  assert.deepEqual(models[0]?.levels, ["low", "medium", "xhigh"]);
  assert.equal(models[0]?.supportsFast, true);
  assert.equal(selectModel(models[0]!).effort, "medium");
  assert.equal(selectModel(models[0]!).fast, false);
  assert.equal(models[1]?.supportsFast, false);
  assert.equal(models[1]?.defaultEffort, null);
});

test("the offline model table drops diagnostics and distinguishes matching IDs on different providers", () => {
  const models = catalogModels({
    table: [
      "Warning: see /private/directory",
      "provider  model             context  max-out  thinking  images",
      "sample    qwen2.5-coder:7b  128K     16.4K    no        no   ",
      "sample    test/model-2      128K     16.4K    yes       no   ",
      "sample    test/model-2      128K     16.4K    yes       no   ",
      "second    test/model-2      128K     16.4K    yes       no   ",
    ].join("\r\n"),
  });
  assert.deepEqual(
    models.map((m) => m.name),
    ["qwen2.5-coder:7b", "test/model-2", "test/model-2"],
  );
  assert.equal(new Set(models.map(modelKey)).size, 3);
  assert.deepEqual(models[0]?.levels, []);
  assert.deepEqual(models[1]?.levels, ["low", "medium", "high"]);
  assert.deepEqual(catalogModels({ table: "No models available." }), []);
});

test("Pi derives reasoning controls from each provider's model capabilities", () => {
  const neon = ipc.piCatalog.pi[0]!;
  const models = catalogModels({
    pi: [
      neon,
      { ...neon, id: "gemini-3.5-flash-lite", thinking: { off: false, xhigh: false } },
      { ...neon, id: "gemini-4-carbon", thinking: { ...neon.thinking, xhigh: false } },
      { ...neon, id: "gemini-4-hydrogen" },
      { ...neon, id: "gemini-helium", thinking: { off: false, minimal: true, xhigh: true } },
      { ...neon, provider: "google-antigravity", thinking: { max: true, medium: false } },
      { ...neon, id: "plain", reasoning: false },
      { ...neon, id: "invalid name" },
      neon,
    ],
  });
  assert.deepEqual(
    models.map((m) => [providerName(m), m.id, m.levels]),
    [
      ["Google AI Ultra", "gemini-3.5-flash-lite", ["minimal", "low", "medium", "high"]],
      ["Google AI Ultra", "gemini-4-carbon", ["low", "medium", "high"]],
      ["Google AI Ultra", "gemini-4-hydrogen", ["low", "medium", "high", "xhigh"]],
      ["Google AI Ultra", "gemini-4-neon", ["low", "medium", "high", "xhigh"]],
      ["Google AI Ultra", "gemini-helium", ["minimal", "low", "medium", "high", "xhigh"]],
      ["Google AI Ultra", "plain", []],
      ["Google Antigravity", "gemini-4-neon", ["none", "minimal", "low", "high", "max"]],
    ],
  );
  assert.ok(models.every((m) => selectModel(m).effort === null && m.supportsImages));
});

test("Pi models are searchable by runner, provider and display name without changing RPC identifiers", () => {
  const [ultra, vertex, custom] = catalogModels({
    table: [
      "google-ai-ultra  gemini-4-neon  1.0M  65.5K   yes  yes",
      "google-vertex    gemini-4-neon  1.0M  65.5K   yes  yes",
      "local-team       qwen2.5:7b     128K  16K     no   no",
    ].join("\n"),
  });
  assert.ok(ultra && vertex && custom);
  assert.equal(ultra.name, "Gemini 4 Neon");
  assert.equal(ultra.id, "gemini-4-neon");
  assert.equal(providerName(ultra), "Google AI Ultra");
  assert.equal(providerName(vertex), "Google Vertex AI");
  assert.equal(providerName(custom), "local-team");
  assert.notEqual(sourceKey(ultra), sourceKey(vertex));
  for (const query of ["PI", "Google", "Google AI Ultra", "gemini-4-neon", "pi neon", "Ultra 4"]) {
    assert.ok(matchesModel(ultra, query, [ultra.name, providerName(ultra)]));
  }
  assert.equal(matchesModel(vertex, "ultra", [vertex.name, providerName(vertex)]), false);
  assert.equal(matchesModel(defaultModel("codex"), "pi", ["OpenAI API"]), false);
  assert.ok(matchesModel(defaultModel("pi"), "本机", ["本机配置的模型"]));
});

test("restoration matches the provider and drops unsupported effort and speed", async () => {
  const { restoreModel } = await import("./preferences.js");
  const model = { ...defaultModel("pi"), provider: "first", id: "example" };
  const other = { ...model, provider: "second" };
  const stored = { model: modelKey(model), effort: "high", fast: true };
  assert.equal(restoreModel(stored, [other]), null);
  assert.deepEqual(restoreModel(stored, [other, model]), selectModel(model));
  const available = { ...model, levels: ["high" as const], supportsFast: true };
  assert.deepEqual(restoreModel(stored, [available]), {
    model: available,
    effort: "high",
    fast: true,
  });
});
