import { spawnSync } from "node:child_process";
import { existsSync, globSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const defaultRoot = path.resolve(import.meta.dirname, "../..");
const desktopPaths = [
  "docs/cli.md",
  "apps/desktop/",
  "crates/",
  "internal/",
  "locales/*.go",
  "locales/*/common.json",
  "locales/*/desktop.json",
  "locales/*/native.json",
  "packages/config/",
  "packages/tsconfig/",
  "scripts/architecture-checks/",
  "scripts/workspace/",
  "scripts/terminal/",
  "scripts/cli.ts",
  "tests/fixtures/",
  ".github/actions/setup-workspace/",
  ".github/workflows/",
  "Cargo.*",
  "go.*",
  "package.json",
  "bun.lock",
  "bunfig.toml",
  "tsconfig.json",
  "vitest.config.ts",
  "turbo.json",
  "mise.toml",
];

export function detectDesktopChanges({
  root = defaultRoot,
  base,
  head = "HEAD",
}: { root?: string; base?: string; head?: string } = {}) {
  if (!base) return { desktop: true, reason: "no-base" };
  // Filter in Git so both sides of a move count, independent of path quoting and diff size.
  const { status, error } = spawnSync(
    "git",
    [
      "diff",
      "--quiet",
      "--no-renames",
      "--end-of-options",
      `${base}^{commit}`,
      `${head}^{commit}`,
      "--",
      ...desktopPaths,
    ],
    { cwd: root, stdio: "ignore" },
  );
  if (error) throw error;
  if (status === 0) return { desktop: false, reason: "unchanged" };
  // New or rewritten branches may not have a reachable base. Check them in full.
  return { desktop: true, reason: status === 1 ? "matched" : "unknown-revision" };
}

// Mirror this workspace's local COPY inputs. Stage-to-stage copies read built artifacts.
export function railwayWatchPaths(root = defaultRoot) {
  const services: Record<string, string[]> = {};
  for (const file of globSync("docker/Dockerfile.*", { cwd: root }).sort()) {
    if (file.endsWith(".dockerignore")) continue;
    const dockerfile = file.split(path.sep).join("/");
    const service = path.basename(file).slice("Dockerfile.".length);
    const ignore = `${dockerfile}.dockerignore`;
    const inputs = new Set([
      dockerfile,
      existsSync(path.join(root, ignore)) ? ignore : ".dockerignore",
    ]);
    const directories = new Set<string>();
    for (const raw of readFileSync(path.join(root, file), "utf8").split(/\r?\n/)) {
      const line = raw.trim();
      if (!/^(COPY|ADD)\s/i.test(line) || /^COPY\s+--from=/i.test(line)) continue;
      // Fail on new syntax instead of reporting incomplete watch paths.
      if (!/^COPY(?:\s+[\w./-]+){2,}$/i.test(line) || /\s--/.test(line)) {
        throw new Error(`${dockerfile}: unsupported build input, update railwayWatchPaths`);
      }
      for (const src of line.split(/\s+/).slice(1, -1)) {
        const source = path.posix.normalize(src).replace(/\/$/, "");
        if (source === "." || source.startsWith("/") || source.startsWith("..")) {
          throw new Error(`${dockerfile}: expected a repository-relative path: ${src}`);
        }
        if (statSync(path.join(root, source)).isDirectory()) directories.add(source);
        else inputs.add(source);
      }
    }
    const dirs = [...directories];
    services[service] = [...inputs, ...dirs]
      .filter((name) => !dirs.some((dir) => name.startsWith(`${dir}/`)))
      .map((name) => (directories.has(name) ? `${name}/**` : name))
      .sort();
  }
  return services;
}
