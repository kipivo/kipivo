import type { HashPort } from "../ports/index.js";

export type PolicyDecision =
  | { effect: "allow"; reason: string }
  | { effect: "require_approval"; reason: string; tier: "L2" | "L3" }
  | { effect: "deny"; reason: string };

export interface PolicyEvaluationInput {
  bot?: boolean;
  runId: string;
  actionKind: string;
  targetPath?: string;
  arguments: Record<string, unknown>;
}

const IMMUTABLE_KERNEL_PATHS = [
  "SOUL.md",
  "AGENTS.md",
  "ARCHITECTURE.md",
  ".kipivo.toml",
  "crates/runner/",
  "tools/architecture-checks/",
  "tools/protocol-sync/",
  ".github/workflows/",
];

const READ_ONLY_TOOLS = new Set(["read", "list", "search", "grep", "status", "diff", "git_diff"]);

const HIGH_RISK_SHELL_PATTERNS = [
  /\brm\s+-rf\b/i,
  /\bsudo\b/i,
  /\bgit\s+push\b/i,
  /\bcurl\b[^|]*\|\s*(?:sh|bash|zsh)\b/i,
  /\bdd\s+if=/i,
  /\bchmod\s+777\b/i,
];

export class PolicyEngine {
  readonly #runScopedGrants = new Map<string, Set<string>>();

  grantForRun(runId: string, grantKey: string): void {
    let set = this.#runScopedGrants.get(runId);
    if (!set) {
      set = new Set();
      this.#runScopedGrants.set(runId, set);
    }
    set.add(grantKey);
  }

  clearRunGrants(runId: string): void {
    this.#runScopedGrants.delete(runId);
  }

  evaluate(input: PolicyEvaluationInput): PolicyDecision {
    const normalizedPath = input.targetPath ? normalizeRelativePath(input.targetPath) : undefined;

    if (normalizedPath && (normalizedPath.startsWith("../") || normalizedPath.startsWith("/"))) {
      return {
        effect: "deny",
        reason: `Path escapes workspace boundary: ${input.targetPath}`,
      };
    }

    if (
      normalizedPath &&
      !READ_ONLY_TOOLS.has(input.actionKind) &&
      IMMUTABLE_KERNEL_PATHS.some(
        (kernelPath) => normalizedPath === kernelPath || normalizedPath.startsWith(kernelPath),
      )
    ) {
      return {
        effect: "require_approval",
        tier: "L3",
        reason: `Immutable kernel path requires human approval: ${normalizedPath}`,
      };
    }

    if (READ_ONLY_TOOLS.has(input.actionKind)) {
      return { effect: "allow", reason: "Read-only inspection tool" };
    }

    if (input.bot) {
      return {
        effect: "require_approval",
        tier: "L2",
        reason: "Bot actions require approval for each change",
      };
    }
    const grantKey = buildRunGrantKey(input);
    if (this.#runScopedGrants.get(input.runId)?.has(grantKey)) {
      return { effect: "allow", reason: `Allowed by run-scoped grant (${grantKey})` };
    }

    if (input.actionKind === "bash" || input.actionKind === "shell") {
      const cmd = typeof input.arguments.cmd === "string" ? input.arguments.cmd : "";
      if (HIGH_RISK_SHELL_PATTERNS.some((pattern) => pattern.test(cmd))) {
        return {
          effect: "require_approval",
          tier: "L3",
          reason: "High-risk shell command requires explicit approval",
        };
      }
      return {
        effect: "require_approval",
        tier: "L2",
        reason: "Shell execution requires approval",
      };
    }

    if (input.actionKind === "skill.script") {
      return {
        effect: "require_approval",
        tier: "L2",
        reason: "Executable skill script requires approval (ADR-014, ADR-015)",
      };
    }

    if (
      input.actionKind === "write" ||
      input.actionKind === "edit" ||
      input.actionKind === "checkpoint_create"
    ) {
      return { effect: "allow", reason: "Scoped worktree file edit or checkpoint" };
    }

    return {
      effect: "require_approval",
      tier: "L2",
      reason: `Tool "${input.actionKind}" requires approval by default`,
    };
  }
}

export function buildRunGrantKey(input: {
  actionKind: string;
  arguments: Record<string, unknown>;
}): string {
  if (input.actionKind === "bash" || input.actionKind === "shell") {
    const cmd = typeof input.arguments.cmd === "string" ? input.arguments.cmd.trim() : "";
    const bin = cmd.split(/\s+/)[0] ?? "";
    return `${input.actionKind}:${bin}`;
  }
  return input.actionKind;
}

export function canonicalizeJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJson(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalizeJson(record[key])}`).join(",")}}`;
}

export function computeApprovalDigest(
  hashPort: HashPort,
  actionKind: string,
  payload: Record<string, unknown>,
): string {
  return hashPort.sha256Hex(canonicalizeJson({ actionKind, payload }));
}

const SECRET_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z0-9 ]+ PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]+ PRIVATE KEY-----/g,
  /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}\b/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{16,}\b/g,
  /\bBearer\s+[A-Za-z0-9._-]{16,}\b/gi,
  /\b([A-Z0-9_]*(?:API_KEY|SECRET|TOKEN|PASSWORD)\s*=\s*)([^\s"']{8,})/g,
];

export function redactSecrets(input: string): string {
  let output = input;
  for (const pattern of SECRET_PATTERNS) {
    output = output.replace(pattern, (...args) => {
      if (args.length >= 4 && typeof args[1] === "string" && args[1].includes("=")) {
        return `${args[1]}[REDACTED]`;
      }
      return "[REDACTED]";
    });
  }
  return output;
}

function normalizeRelativePath(raw: string): string {
  const replaced = raw.replaceAll("\\", "/").replace(/^\.\//, "");
  return replaced;
}
