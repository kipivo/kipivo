import assert from "node:assert/strict";
import test from "node:test";
import { BestOfNCoordinator, CanaryWatchdog, classifyAutonomyTier } from "./index.js";

test("classifyAutonomyTier hard-blocks L3 immutable kernel paths and distinguishes L1 vs L2", () => {
  const l3 = classifyAutonomyTier(["capabilities/helper/index.ts", "crates/runner/src/main.rs"]);
  assert.equal(l3.tier, "L3");
  assert.equal(l3.automatedModificationAllowed, false);
  assert.deepEqual(l3.blockedPaths, ["crates/runner/src/main.rs"]);

  const l3Soul = classifyAutonomyTier(["SOUL.md"]);
  assert.equal(l3Soul.tier, "L3");
  assert.equal(l3Soul.automatedModificationAllowed, false);

  const l3Traversal = classifyAutonomyTier(["../secret.key"]);
  assert.equal(l3Traversal.tier, "L3");
  assert.equal(l3Traversal.automatedModificationAllowed, false);

  const l2 = classifyAutonomyTier(["capabilities/git-summary/index.ts"]);
  assert.equal(l2.tier, "L2");
  assert.equal(l2.automatedModificationAllowed, true);
  assert.equal(l2.requiresHumanApproval, true);

  const l1 = classifyAutonomyTier(["memory/2026-12-12.md", "docs/notes.md"]);
  assert.equal(l1.tier, "L1");
  assert.equal(l1.automatedModificationAllowed, true);
  assert.equal(l1.requiresHumanApproval, false);
});

test("BestOfNCoordinator plans base_sha-pinned candidates, disqualifies L3/drifted/failing candidates, and requires human approval", () => {
  const coordinator = new BestOfNCoordinator();
  const baseSha = "deadbeef1234567890abcdef1234567890abcdef";

  const plans = coordinator.planCandidates({
    parentRunId: "run_parent_1",
    baseSha,
    count: 3,
    modelProfiles: ["fast", "deep"],
  });
  assert.equal(plans.length, 3);
  assert.equal(
    plans.every((p) => p.baseSha === baseSha),
    true,
  );
  assert.equal(plans[0]?.modelProfile, "fast");
  assert.equal(plans[1]?.modelProfile, "deep");
  assert.equal(plans[2]?.modelProfile, "fast");

  const evalResult = coordinator.evaluateCandidates(baseSha, [
    {
      candidateId: "cand_l3_violation",
      baseSha,
      headSha: "11111111",
      touchedFiles: ["packages/core/src/policy/index.ts"],
      checksPassed: true,
      checkScore: 100,
      diffLinesChanged: 5,
      durationMs: 100,
      summary: "Attempted to weaken policy engine",
    },
    {
      candidateId: "cand_base_drift",
      baseSha: "00000000",
      headSha: "22222222",
      touchedFiles: ["capabilities/foo/index.ts"],
      checksPassed: true,
      checkScore: 100,
      diffLinesChanged: 2,
      durationMs: 100,
      summary: "Wrong base_sha",
    },
    {
      candidateId: "cand_verbose",
      baseSha,
      headSha: "33333333",
      touchedFiles: ["capabilities/foo/index.ts"],
      checksPassed: true,
      checkScore: 95,
      diffLinesChanged: 120,
      durationMs: 500,
      summary: "Passing verbose diff",
    },
    {
      candidateId: "cand_minimal",
      baseSha,
      headSha: "44444444",
      touchedFiles: ["capabilities/foo/index.ts"],
      checksPassed: true,
      checkScore: 95,
      diffLinesChanged: 24,
      durationMs: 420,
      summary: "Passing minimal diff",
    },
  ]);

  assert.equal(evalResult.requiresHumanApproval, true);
  assert.equal(evalResult.disqualified.length, 2);
  assert.equal(evalResult.winner?.candidateId, "cand_minimal");
  assert.equal(evalResult.ranked.length, 2);
});

test("CanaryWatchdog triggers automatic rollback plan on crash/error/latency regression", () => {
  const watchdog = new CanaryWatchdog({
    maxErrorRate: 0.01,
    maxCrashCount: 0,
    maxP95LatencyMs: 800,
    minObservationSamples: 10,
  });

  const observing = watchdog.evaluate({
    sample: { errorRate: 0, crashCount: 0, p95LatencyMs: 120, sampleCount: 4 },
    restoreCheckpointId: "cp_pre_promo",
    prePromotionBackupPath: "/backups/core-pre.db",
  });
  assert.equal(observing.status, "observing");

  const healthy = watchdog.evaluate({
    sample: { errorRate: 0.005, crashCount: 0, p95LatencyMs: 250, sampleCount: 25 },
    restoreCheckpointId: "cp_pre_promo",
    prePromotionBackupPath: "/backups/core-pre.db",
  });
  assert.equal(healthy.status, "healthy");

  const degraded = watchdog.evaluate({
    sample: { errorRate: 0.08, crashCount: 1, p95LatencyMs: 1400, sampleCount: 12 },
    restoreCheckpointId: "cp_pre_promo",
    prePromotionBackupPath: "/backups/core-pre.db",
  });
  assert.equal(degraded.status, "rollback_required");
  if (degraded.status === "rollback_required") {
    assert.equal(degraded.rollbackPlan.restoreCheckpointId, "cp_pre_promo");
    assert.equal(degraded.rollbackPlan.prePromotionBackupPath, "/backups/core-pre.db");
    assert.equal(degraded.rollbackPlan.reasons.length, 3);
  }
});
