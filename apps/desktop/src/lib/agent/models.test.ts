import assert from "node:assert/strict";
import { test } from "vitest";
import { catalogModels, modelKey, selectModel } from "./models.ts";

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
  assert.deepEqual(catalogModels({ table: "No models available." }), []);
});
