import {
  existsSync,
  globSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import path from "node:path";

const defaultRoot = path.resolve(import.meta.dirname, "../..");

export const APPROVED_SKILL_PACKAGES = Object.freeze([
  { pkg: "@tanstack/react-router", from: "apps/web" },
  { pkg: "@tanstack/react-start", from: "apps/web" },
  { pkg: "@voidmix/ui", from: "packages/ui" },
  { pkg: "drizzle-kit", from: "packages/db" },
]);

function resolvePackageRoot(root: string, pkg: string, fromDir: string) {
  for (const base of [path.join(root, fromDir), root]) {
    const candidate = path.join(base, "node_modules", ...pkg.split("/"));
    if (existsSync(candidate)) {
      return realpathSync(candidate);
    }
  }
  return null;
}

function cleanStaleDependencyLinks(dir: string) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (!lstatSync(full).isSymbolicLink()) continue;
    const target = readlinkSync(full).replaceAll("\\", "/");
    const resolved = path.resolve(dir, target);
    if (target.includes("node_modules/") || !existsSync(resolved)) {
      unlinkSync(full);
    }
  }
}

export function syncDependencySkills({
  root = defaultRoot,
  packages = APPROVED_SKILL_PACKAGES,
} = {}) {
  const agentsDir = path.join(root, ".agents", "skills");
  const claudeDir = path.join(root, ".claude", "skills");
  mkdirSync(agentsDir, { recursive: true });
  mkdirSync(claudeDir, { recursive: true });

  cleanStaleDependencyLinks(agentsDir);
  cleanStaleDependencyLinks(claudeDir);

  const linked = [];
  for (const { pkg, from } of packages) {
    const pkgRoot = resolvePackageRoot(root, pkg, from);
    if (!pkgRoot) continue;
    const skillsRoot = path.join(pkgRoot, "skills");
    if (!existsSync(skillsRoot)) continue;
    for (const skillMd of globSync("**/SKILL.md", { cwd: skillsRoot })) {
      const skillDir = path.dirname(path.join(skillsRoot, skillMd));
      // Skip nested reference sub-skills inside a parent skill directory.
      const parentDir = path.dirname(skillDir);
      if (parentDir !== skillsRoot && existsSync(path.join(parentDir, "SKILL.md"))) continue;
      const name = path.basename(skillDir);
      if (name.startsWith("kipivo-")) continue;
      const dest = path.join(agentsDir, name);
      // Never overwrite tracked repository or pinned skills.
      if (existsSync(dest) || lstatSync(dest, { throwIfNoEntry: false })) continue;
      const relTarget = path.relative(agentsDir, skillDir).split(path.sep).join("/");
      symlinkSync(relTarget, dest, "dir");

      const claudeDest = path.join(claudeDir, name);
      if (!existsSync(claudeDest) && !lstatSync(claudeDest, { throwIfNoEntry: false })) {
        symlinkSync(`../../.agents/skills/${name}`, claudeDest, "dir");
      }
      linked.push(name);
    }
  }
  return linked.sort();
}

if (import.meta.main) {
  syncDependencySkills();
}
