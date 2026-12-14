import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkWorkspaceArchitecture } from "../architecture-checks/run.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const checks = [];

function record(name, ok, detail) {
  checks.push({ name, ok, detail });
}

// 1. Architecture boundary enforcement
const archErrors = checkWorkspaceArchitecture(REPO_ROOT);
record(
  "Architecture boundaries (ADR-004/006/007/008/015/016)",
  archErrors.length === 0,
  archErrors.length === 0 ? "0 violations" : archErrors.join("; "),
);

// 2. Enforce the accepted baseline and any later ADRs added to the index or disk.
const adrDir = path.join(REPO_ROOT, "docs", "adr");
const index = fs.readFileSync(path.join(adrDir, "README.md"), "utf8");
const indexed = new Set(Array.from(index.matchAll(/\((ADR-\d{3}\.md)\)/g), (m) => m[1]));
const files = new Set(fs.readdirSync(adrDir).filter((name) => /^ADR-\d{3}\.md$/.test(name)));
const last = Math.max(16, ...[...files, ...indexed].map((name) => Number(name.slice(4, 7))));
const missingAdrs = [];
for (let i = 1; i <= last; i += 1) {
  const name = `ADR-${String(i).padStart(3, "0")}.md`;
  if (!files.has(name)) missingAdrs.push(name);
  if (!indexed.has(name)) missingAdrs.push(`README.md link to ${name}`);
}
record(
  `ADR documentation completeness (ADR-001..ADR-${String(last).padStart(3, "0")})`,
  missingAdrs.length === 0,
  missingAdrs.length === 0
    ? `${last}/${last} present and indexed`
    : `Missing: ${missingAdrs.join(", ")}`,
);

// 3. Cross-language Runner Golden Fixtures present
const fixturesPath = path.join(
  REPO_ROOT,
  "packages",
  "test-kit",
  "fixtures",
  "runner",
  "messages.json",
);
const fixturesData = fs.existsSync(fixturesPath)
  ? JSON.parse(fs.readFileSync(fixturesPath, "utf8"))
  : null;
const coreCount = Array.isArray(fixturesData?.coreToRunner) ? fixturesData.coreToRunner.length : 0;
const runnerCount = Array.isArray(fixturesData?.runnerToCore)
  ? fixturesData.runnerToCore.length
  : 0;
record(
  "Runner cross-language Golden Fixtures (ADR-012)",
  coreCount >= 10 && runnerCount >= 8,
  `${coreCount} core->runner + ${runnerCount} runner->core fixtures`,
);

// 4. Local SQLite baseline and driver. The architecture check restricts BotStore query imports.
const storagePkg = JSON.parse(
  fs.readFileSync(path.join(REPO_ROOT, "packages", "storage", "package.json"), "utf8"),
);
const storageDeps = Object.keys({
  ...storagePkg.dependencies,
  ...storagePkg.devDependencies,
  ...storagePkg.optionalDependencies,
  ...storagePkg.peerDependencies,
});
const storageSrc = path.join(REPO_ROOT, "packages", "storage", "src");
const storageClean =
  !storageDeps.some((name) => ["better-sqlite3", "sqlite3", "drizzle-kit"].includes(name)) &&
  fs.existsSync(path.join(storageSrc, "schema.ts")) &&
  fs.readFileSync(path.join(storageSrc, "sqlite-storage.ts"), "utf8").includes("node:sqlite");
record(
  "Local storage uses built-in node:sqlite (ADR-002)",
  storageClean,
  storageClean
    ? "node:sqlite baseline verified"
    : "Check the SQLite baseline, driver and migration dependencies",
);

// 5. Cloud PostgreSQL Drizzle migrations present (supports Drizzle Kit v1 folder layout)
const pgMigrationsDir = path.join(REPO_ROOT, "packages", "db", "drizzle");
const pgSqlFiles = [];
if (fs.existsSync(pgMigrationsDir)) {
  for (const entry of fs.readdirSync(pgMigrationsDir, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith(".sql")) {
      pgSqlFiles.push(entry.name);
    } else if (entry.isDirectory()) {
      const nestedSql = path.join(pgMigrationsDir, entry.name, "migration.sql");
      if (fs.existsSync(nestedSql)) {
        pgSqlFiles.push(`${entry.name}/migration.sql`);
      }
    }
  }
}
record(
  "Cloud PostgreSQL Drizzle migrations baseline",
  pgSqlFiles.length >= 1,
  `${pgSqlFiles.length} SQL migration(s) in packages/db/drizzle`,
);

// 6. All 5 apps present (desktop, mobile, cli, web, api)
const requiredApps = ["desktop", "mobile", "cli", "web", "api"];
const missingApps = requiredApps.filter(
  (app) => !fs.existsSync(path.join(REPO_ROOT, "apps", app, "package.json")),
);
record(
  "All 5 product surfaces present (desktop/mobile/cli/web/api)",
  missingApps.length === 0,
  missingApps.length === 0 ? "5/5 surfaces present" : `Missing: ${missingApps.join(", ")}`,
);

// 7. GA 6-Gate Acceptance Matrix test suite present
const matrixPath = path.join(
  REPO_ROOT,
  "packages",
  "daemon",
  "src",
  "runtime",
  "acceptance-matrix.test.ts",
);
record(
  "GA 6-gate minimum acceptance matrix suite",
  fs.existsSync(matrixPath),
  fs.existsSync(matrixPath) ? "packages/daemon/src/runtime/acceptance-matrix.test.ts" : "Missing",
);

// 8. CI workflow + Host Runtime installer + Sidecar stager present
const opsFiles = [
  ".github/workflows/ci.yml",
  "tools/packaging/install.sh",
  "tools/packaging/stage-sidecars.mjs",
  "docs/operations/deployment.md",
];
const missingOps = opsFiles.filter((rel) => !fs.existsSync(path.join(REPO_ROOT, rel)));
record(
  "CI, packaging & deployment scripts",
  missingOps.length === 0,
  missingOps.length === 0 ? "4/4 present" : `Missing: ${missingOps.join(", ")}`,
);

let failed = 0;
console.log("Kipivo GA Freeze Readiness Verification:");
for (const item of checks) {
  const icon = item.ok ? "PASS" : "FAIL";
  console.log(`  [${icon}] ${item.name} — ${item.detail}`);
  if (!item.ok) failed += 1;
}

if (failed > 0) {
  console.error(`\nGA readiness check failed (${failed} issue(s)).`);
  process.exit(1);
}

console.log(`\nAll ${checks.length}/${checks.length} GA freeze readiness checks passed.`);
