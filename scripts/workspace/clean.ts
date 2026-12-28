import { existsSync, lstatSync } from "node:fs";
import { rm } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";

const defaultRoot = path.resolve(import.meta.dirname, "../..");

interface CleanOptions {
  cache?: boolean;
  dist?: boolean;
  rust?: boolean;
  turbo?: boolean;
  deep?: boolean;
  all?: boolean;
}

export const cleanFlags = {
  cache: { type: "boolean", description: "Clean local runtime and coverage caches" },
  dist: {
    type: "boolean",
    description: "Clean app archives, embedded UI and Nitro outputs including Docs",
  },
  rust: { type: "boolean", description: "Clean the workspace's Rust target/ directory" },
  "no-rust": { type: "boolean", description: "Keep target/ for incremental Rust builds" },
  turbo: { type: "boolean", description: "Clean the local .turbo directory" },
  all: { type: "boolean", description: "Clean cache, dist, Rust and Turbo outputs (default)" },
  deep: {
    type: "boolean",
    description: "Also remove the entire desktop, CLI and root .cache directories",
  },
  "dry-run": { type: "boolean", description: "List targets without deleting files" },
} as const;

export function parseCleanArgs(rawArgs: string[]) {
  // A package runner may forward its separator. Never ignore unknown options on a destructive command.
  const { values } = parseArgs({
    args: rawArgs[0] === "--" ? rawArgs.slice(1) : rawArgs,
    options: cleanFlags,
  });
  const { "dry-run": dryRun, "no-rust": keepRust, ...targets } = values;
  if (keepRust && targets.rust) throw new Error("Choose either --rust or --no-rust.");
  return { ...targets, rust: keepRust ? false : targets.rust, dryRun };
}

function cleanCandidates({ cache, dist, rust, turbo, deep, all }: CleanOptions) {
  const selectAll = all || deep || (!cache && !dist && !rust && !turbo);
  const candidates = [];
  if (selectAll || cache) {
    candidates.push(deep ? "apps/desktop/.cache" : "apps/desktop/.cache/runtime", "coverage");
    candidates.push(deep ? "crates/cli/.cache" : "crates/cli/.cache/test");
  }
  if (selectAll || dist) {
    candidates.push(
      "apps/desktop/dist",
      "crates/cli/dist",
      "apps/desktop/embed/app",
      "apps/api/.output",
      "apps/docs/.output",
      "apps/web/.output",
      "apps/relay/dist",
    );
  }
  if (selectAll || turbo) {
    candidates.push(".turbo");
  }
  // Never follow CARGO_TARGET_DIR into another checkout or a shared build cache.
  if (rust ?? selectAll) {
    candidates.push("target");
  }
  if (deep) {
    candidates.push(".cache");
  }

  return candidates;
}

export function planCleanTargets(root: string, options: CleanOptions = {}) {
  const remove = [];
  const skipped = [];
  candidate: for (const relative of cleanCandidates(options)) {
    let fullPath = root;
    for (const part of relative.split("/")) {
      fullPath = path.join(fullPath, part);
      const entry = lstatSync(fullPath, { throwIfNoEntry: false });
      if (!entry) continue candidate;
      if (!entry.isDirectory()) {
        skipped.push({ path: relative, reason: "linked or non-directory path" });
        continue candidate;
      }
      // Desktop and CLI publishers reserve the parent of runtime/ and dev/.
      if (existsSync(path.join(fullPath, ".publishing"))) {
        skipped.push({ path: relative, reason: "active .publishing reservation" });
        continue candidate;
      }
    }
    remove.push({ path: relative, fullPath });
  }
  return { remove, skipped };
}

export async function runClean({
  root = defaultRoot,
  dryRun = false,
  ...options
}: CleanOptions & { root?: string; dryRun?: boolean } = {}) {
  const plan = planCleanTargets(root, options);
  if (!dryRun) {
    for (const item of plan.remove) {
      await rm(item.fullPath, { recursive: true, force: true });
    }
  }
  return plan;
}
