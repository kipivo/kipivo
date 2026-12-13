import fs from "node:fs";
import path from "node:path";
import { parseSkillDocument, type SkillRegistry, type SkillScope } from "@kipivo/core";

export interface SkillDiscoveryRoot {
  dir: string;
  scope: SkillScope;
}

export function discoverSkillsIntoRegistry(
  registry: SkillRegistry,
  roots: readonly SkillDiscoveryRoot[],
): number {
  let loaded = 0;

  for (const root of roots) {
    if (!fs.existsSync(root.dir)) continue;
    for (const entry of fs.readdirSync(root.dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const skillDir = path.join(root.dir, entry.name);
      const skillFile = path.join(skillDir, "SKILL.md");
      if (!fs.existsSync(skillFile)) continue;

      const rawContent = fs.readFileSync(skillFile, "utf8");
      const hasScripts = fs.existsSync(path.join(skillDir, "scripts"));
      const doc = parseSkillDocument({
        sourcePath: skillFile,
        scope: root.scope,
        rawContent,
        hasScripts,
      });
      registry.register(doc);
      loaded += 1;
    }
  }

  return loaded;
}

export function defaultSkillDiscoveryRoots(options: {
  projectRoot?: string;
  homeDir: string;
  globalDir?: string;
  builtinSkillsDir?: string;
}): SkillDiscoveryRoot[] {
  const roots: SkillDiscoveryRoot[] = [];
  if (options.builtinSkillsDir) {
    roots.push({ dir: options.builtinSkillsDir, scope: "builtin" });
  }
  roots.push({
    dir: options.globalDir ?? path.join(options.homeDir, ".kipivo/skills"),
    scope: "global",
  });
  if (options.projectRoot) {
    roots.push({ dir: path.join(options.projectRoot, ".agents/skills"), scope: "project" });
    roots.push({ dir: path.join(options.projectRoot, ".kipivo/skills"), scope: "project" });
  }
  return roots;
}
