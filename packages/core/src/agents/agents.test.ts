import assert from "node:assert/strict";
import test from "node:test";
import { BudgetGuard, ContextCompactor, createSubagentPlan, ProviderPool } from "./index.js";

test("ProviderPool selects by priority, fails over with exponential backoff, and recovers on success", () => {
  const pool = new ProviderPool(
    [
      { name: "fallback", provider: "anthropic", modelId: "claude-sonnet-4-5", priority: 20 },
      { name: "primary", provider: "openai", modelId: "gpt-5-codex", priority: 10 },
    ],
    { baseCooldownMs: 1_000 },
  );

  assert.equal(pool.selectProfile(0).name, "primary");

  const fail1 = pool.reportFailure("primary", 1000);
  assert.equal(fail1.failures, 1);
  assert.equal(fail1.cooldownUntilMs, 2000);

  // While primary is cooling down, pool selects fallback
  assert.equal(pool.selectProfile(1500).name, "fallback");

  // After cooldown expires, primary is eligible again
  assert.equal(pool.selectProfile(2500).name, "primary");

  // Reporting success resets failure state
  pool.reportSuccess("primary");
  assert.equal(pool.selectProfile(2500).name, "primary");
});

test("ContextCompactor emits compaction_summary and always re-injects SOUL.md, AGENTS.md, and Goal anchors", () => {
  const compactor = new ContextCompactor({
    contextWindowTokens: 200,
    triggerRatio: 0.5,
    keepRecentTurns: 2,
  });

  const turns = Array.from({ length: 8 }, (_, idx) => ({
    role: idx % 2 === 0 ? ("user" as const) : ("assistant" as const),
    content:
      `Turn ${idx + 1}: implementing isolated worktree feature verification with long details `.repeat(
        4,
      ),
  }));

  const result = compactor.compact(turns, {
    soulMd: "Always be concise and verify tests.",
    agentsMd: "Never bypass PolicyEngine.",
    activeGoalSummary: "Ship Wave 3 Harness Engine.",
  });

  assert.equal(result.compacted, true);
  assert.equal(result.droppedTurns, 6);
  assert.equal(result.turns.length, 3);
  assert.ok(result.summaryBlock?.includes("<compaction_summary>"));
  assert.ok(result.summaryBlock?.includes("<soul>"));
  assert.ok(result.summaryBlock?.includes("Never bypass PolicyEngine."));
  assert.ok(result.summaryBlock?.includes("Ship Wave 3 Harness Engine."));
  assert.equal(result.estimatedTokensAfter < result.estimatedTokensBefore, true);
});

test("createSubagentPlan shares parent BudgetGuard and refuses spawning when parent budget is exceeded", () => {
  const parentBudget = new BudgetGuard({ maxTotalTokens: 100 });
  const plan = createSubagentPlan({
    subagentId: "sub_1",
    parentRunId: "run_parent",
    role: "Code Reviewer",
    prompt: "Check diff",
    parentBudget,
  });

  // Spend through child reflects directly in parent budget
  plan.sharedBudget.record({ inputTokens: 80, outputTokens: 30, costUsd: 0.01 });
  assert.equal(parentBudget.snapshot().exceeded, true);

  assert.throws(
    () =>
      createSubagentPlan({
        subagentId: "sub_2",
        parentRunId: "run_parent",
        role: "Blocked Reviewer",
        prompt: "Should fail",
        parentBudget,
      }),
    /parent run budget is already exceeded/,
  );
});
