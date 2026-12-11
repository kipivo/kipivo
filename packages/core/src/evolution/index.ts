export type AutonomyTier = "L1" | "L2" | "L3";

export interface AutonomyClassification {
  tier: AutonomyTier;
  blockedPaths: string[];
  automatedModificationAllowed: boolean;
  requiresHumanApproval: boolean;
  reason: string;
}

const IMMUTABLE_L3_KERNEL_PATTERNS: readonly RegExp[] = [
  /^SOUL\.md$/i,
  /^AGENTS\.md$/i,
  /^ARCHITECTURE\.md$/i,
  /^\.kipivo\.toml$/i,
  /^crates\/runner\//,
  /^packages\/storage\/src\/schema\.ts$/,
  /^packages\/auth\//,
  /^packages\/core\/src\/policy\//,
  /^packages\/core\/src\/evolution\//,
  /^tools\/architecture-checks\//,
  /^tools\/protocol-sync\//,
  /^\.github\/workflows\//,
  /\.(?:pem|key|p12|keystore)$/i,
];

const L2_CAPABILITY_PREFIXES = ["capabilities/", ".agents/skills/"];

const L1_MEMORY_PREFIXES = ["memory/", "docs/"];

function normalizePath(raw: string): string {
  return raw.replaceAll("\\", "/").replace(/^\.\//, "").trim();
}

/**
 * Classifies a proposed file change set into Phase 7 autonomy tiers:
 * - L3: Immutable kernel & security boundary paths — NEVER modifiable automatically.
 * - L2: Isolated capability/skill modules — allowed inside worktree sandbox, requires human promotion.
 * - L1: Traceable workspace/memory updates.
 */
export function classifyAutonomyTier(filePaths: readonly string[]): AutonomyClassification {
  const blockedPaths: string[] = [];
  let hasL2 = false;
  let hasGeneralCode = false;

  for (const raw of filePaths) {
    const normalized = normalizePath(raw);
    if (
      normalized.startsWith("/") ||
      normalized.startsWith("../") ||
      normalized.includes("/../") ||
      IMMUTABLE_L3_KERNEL_PATTERNS.some((re) => re.test(normalized))
    ) {
      blockedPaths.push(normalized);
      continue;
    }

    if (L2_CAPABILITY_PREFIXES.some((prefix) => normalized.startsWith(prefix))) {
      hasL2 = true;
      continue;
    }

    if (!L1_MEMORY_PREFIXES.some((prefix) => normalized.startsWith(prefix))) {
      hasGeneralCode = true;
    }
  }

  if (blockedPaths.length > 0) {
    return {
      tier: "L3",
      blockedPaths,
      automatedModificationAllowed: false,
      requiresHumanApproval: true,
      reason: `Immutable L3 kernel paths cannot be modified automatically: ${blockedPaths.join(", ")}`,
    };
  }

  if (hasL2 || hasGeneralCode) {
    return {
      tier: "L2",
      blockedPaths: [],
      automatedModificationAllowed: true,
      requiresHumanApproval: true,
      reason: hasL2
        ? "Isolated L2 capability/skill module requires worktree verification and human promotion"
        : "Scoped code modification requires Best-of-N verification and human promotion",
    };
  }

  return {
    tier: "L1",
    blockedPaths: [],
    automatedModificationAllowed: true,
    requiresHumanApproval: false,
    reason: "Traceable L1 memory/documentation update",
  };
}

export interface BestOfNCandidatePlan {
  candidateId: string;
  parentRunId: string;
  baseSha: string;
  branchHint: string;
  modelProfile: string;
  ordinal: number;
}

export interface BestOfNCandidateResult {
  candidateId: string;
  baseSha: string;
  headSha: string;
  touchedFiles: string[];
  checksPassed: boolean;
  /** Normalized 0..100 score from immutable base_sha check suite. */
  checkScore: number;
  diffLinesChanged: number;
  durationMs: number;
  summary: string;
}

export interface DisqualifiedCandidate {
  candidateId: string;
  reason: string;
}

export interface BestOfNEvaluation {
  baseSha: string;
  winner: BestOfNCandidateResult | null;
  ranked: BestOfNCandidateResult[];
  disqualified: DisqualifiedCandidate[];
  requiresHumanApproval: true;
  promotionSummary: string;
}

export class BestOfNCoordinator {
  planCandidates(input: {
    parentRunId: string;
    baseSha: string;
    count: number;
    modelProfiles?: readonly string[];
  }): BestOfNCandidatePlan[] {
    const safeCount = Math.max(1, Math.min(16, Math.floor(input.count)));
    const profiles =
      input.modelProfiles && input.modelProfiles.length > 0 ? input.modelProfiles : ["default"];

    const plans: BestOfNCandidatePlan[] = [];
    for (let i = 0; i < safeCount; i += 1) {
      const ordinal = i + 1;
      const modelProfile = profiles[i % profiles.length] ?? "default";
      plans.push({
        candidateId: `${input.parentRunId}_cand_${ordinal}`,
        parentRunId: input.parentRunId,
        baseSha: input.baseSha,
        branchHint: `kipivo/best-of-n/${input.parentRunId}/c${ordinal}`,
        modelProfile,
        ordinal,
      });
    }
    return plans;
  }

  evaluateCandidates(
    expectedBaseSha: string,
    candidates: readonly BestOfNCandidateResult[],
  ): BestOfNEvaluation {
    const eligible: BestOfNCandidateResult[] = [];
    const disqualified: DisqualifiedCandidate[] = [];

    for (const candidate of candidates) {
      if (candidate.baseSha !== expectedBaseSha) {
        disqualified.push({
          candidateId: candidate.candidateId,
          reason: `Base SHA mismatch (expected ${expectedBaseSha}, got ${candidate.baseSha})`,
        });
        continue;
      }

      const tier = classifyAutonomyTier(candidate.touchedFiles);
      if (tier.tier === "L3") {
        disqualified.push({
          candidateId: candidate.candidateId,
          reason: tier.reason,
        });
        continue;
      }

      if (!candidate.checksPassed) {
        disqualified.push({
          candidateId: candidate.candidateId,
          reason: "Failed immutable base_sha check suite",
        });
        continue;
      }

      eligible.push(candidate);
    }

    const ranked = [...eligible].sort((a, b) => {
      if (b.checkScore !== a.checkScore) return b.checkScore - a.checkScore;
      if (a.diffLinesChanged !== b.diffLinesChanged) {
        return a.diffLinesChanged - b.diffLinesChanged;
      }
      if (a.durationMs !== b.durationMs) return a.durationMs - b.durationMs;
      return a.candidateId.localeCompare(b.candidateId);
    });

    const winner = ranked[0] ?? null;
    const promotionSummary = winner
      ? `Candidate ${winner.candidateId} (score=${winner.checkScore}, diffLines=${winner.diffLinesChanged}) ready for human-confirmed promotion onto ${expectedBaseSha.slice(0, 8)}`
      : `No eligible Best-of-N candidate passed immutable checks (${disqualified.length} disqualified)`;

    return {
      baseSha: expectedBaseSha,
      winner,
      ranked,
      disqualified,
      requiresHumanApproval: true,
      promotionSummary,
    };
  }
}

export interface CanaryThresholds {
  maxErrorRate: number;
  maxCrashCount: number;
  maxP95LatencyMs: number;
  minObservationSamples: number;
}

export interface CanarySample {
  errorRate: number;
  crashCount: number;
  p95LatencyMs: number;
  sampleCount: number;
}

export interface CanaryRollbackPlan {
  restoreCheckpointId: string;
  prePromotionBackupPath: string;
  reasons: string[];
}

export type CanaryVerdict =
  | { status: "observing"; samplesRemaining: number }
  | { status: "healthy" }
  | { status: "rollback_required"; rollbackPlan: CanaryRollbackPlan };

/**
 * Out-of-band Canary Watchdog:
 * Monitors post-promotion runtime telemetry and emits an automatic rollback plan
 * back to the pre-promotion checkpoint + verified SQLite backup if regressions appear.
 */
export class CanaryWatchdog {
  readonly #thresholds: CanaryThresholds;

  constructor(thresholds: Partial<CanaryThresholds> = {}) {
    this.#thresholds = {
      maxErrorRate: thresholds.maxErrorRate ?? 0.02,
      maxCrashCount: thresholds.maxCrashCount ?? 0,
      maxP95LatencyMs: thresholds.maxP95LatencyMs ?? 1500,
      minObservationSamples: thresholds.minObservationSamples ?? 20,
    };
  }

  evaluate(input: {
    sample: CanarySample;
    restoreCheckpointId: string;
    prePromotionBackupPath: string;
  }): CanaryVerdict {
    const reasons: string[] = [];
    if (input.sample.crashCount > this.#thresholds.maxCrashCount) {
      reasons.push(
        `Crash count ${input.sample.crashCount} exceeded threshold ${this.#thresholds.maxCrashCount}`,
      );
    }
    if (input.sample.errorRate > this.#thresholds.maxErrorRate) {
      reasons.push(
        `Error rate ${(input.sample.errorRate * 100).toFixed(2)}% exceeded ${(this.#thresholds.maxErrorRate * 100).toFixed(2)}%`,
      );
    }
    if (input.sample.p95LatencyMs > this.#thresholds.maxP95LatencyMs) {
      reasons.push(
        `p95 latency ${input.sample.p95LatencyMs}ms exceeded ${this.#thresholds.maxP95LatencyMs}ms`,
      );
    }

    if (reasons.length > 0) {
      return {
        status: "rollback_required",
        rollbackPlan: {
          restoreCheckpointId: input.restoreCheckpointId,
          prePromotionBackupPath: input.prePromotionBackupPath,
          reasons,
        },
      };
    }

    if (input.sample.sampleCount < this.#thresholds.minObservationSamples) {
      return {
        status: "observing",
        samplesRemaining: this.#thresholds.minObservationSamples - input.sample.sampleCount,
      };
    }

    return { status: "healthy" };
  }
}
