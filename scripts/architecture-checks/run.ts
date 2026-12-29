import { globSync, readFileSync, realpathSync } from "node:fs";
import { isBuiltin } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type Node, type Program, parseSync, Visitor } from "oxc-parser";
import { resolveLocalImport } from "./resolve.js";
import { checkRustWorkspace } from "./rust.js";
import { isRouteHandlerImport } from "./web.js";

// Allowed production dependencies, without the @kipivo/ prefix.
const dependencies: Record<string, string[]> = {
  "apps/api": ["auth", "config", "contract", "db", "rpc"],
  "apps/desktop": [],
  "apps/docs": ["config", "ui"],
  "apps/relay": ["config", "protocol"],
  "apps/web": ["auth", "config", "contract", "i18n", "rpc", "ui"],
  "packages/auth": ["config", "db"],
  "packages/config": [],
  "packages/contract": [],
  "packages/db": ["config"],
  "packages/i18n": [],
  "packages/protocol": [],
  "packages/rpc": ["auth", "contract", "db", "protocol"],
  "packages/tsconfig": [],
  "packages/ui": [],
};

const expectedEntries: Record<string, Record<string, string>> = {
  "apps/api": {
    "@kipivo/auth": "@kipivo/auth/server",
    "@kipivo/contract": "@kipivo/contract/api",
    "@kipivo/rpc": "@kipivo/rpc/server",
  },
  "apps/web": {
    "@kipivo/auth": "@kipivo/auth/client",
    "@kipivo/contract": "@kipivo/contract/api",
    "@kipivo/rpc": "@kipivo/rpc/client",
  },
  "packages/rpc": {
    "@kipivo/auth": "@kipivo/auth/server",
    "@kipivo/contract": "@kipivo/contract/api",
  },
};

const scriptOnlyDevDependencies = new Set(["citty", "picocolors", "semver", "smol-toml", "yaml"]);

const manifestDependencySections = [
  "dependencies",
  "optionalDependencies",
  "peerDependencies",
  "devDependencies",
] as const;

type Manifest = {
  name: string;
  exports?: string | Record<string, unknown>;
} & Partial<Record<(typeof manifestDependencySections)[number], Record<string, string>>>;
type Workspace = { manifest: string; pkg: Manifest };
type Project = { unit: string; packages: Map<string, Manifest>; errors: string[] };
type Unit = Project & { dir: string; declared: Set<string> };

interface LayerRule {
  match(file: string): boolean;
  forbidLocal?(target: string): boolean;
  forbidExternal?(spec: string): boolean;
  reason: string;
}

interface Source extends Unit {
  file: string;
  fullPath: string;
  location: string;
  browser: boolean;
  program: Program;
  localDeps: Set<string>;
  unitRules: LayerRule[];
}

// Fine-grained file/layer dependency rules inspired by single-DAG architecture checks.
const layeringRules: Record<string, LayerRule[]> = {
  "apps/desktop": [
    {
      match: (file) => file.startsWith("src/shared/"),
      forbidLocal: (target) => target.startsWith("src/features/") || target.startsWith("src/app/"),
      reason: "desktop shared modules must not depend upward on features or app orchestration",
    },
  ],
  "packages/ui": [
    {
      match: () => true,
      forbidExternal: (spec) => spec === "@hugeicons/core-free-icons",
      reason:
        "import individual icon subpaths instead of the root @hugeicons/core-free-icons barrel",
    },
  ],
};

function findImportCycles(graph: Map<string, Set<string>>) {
  const cycles: string[] = [];
  const state = new Map<string, number>();
  const stack: string[] = [];
  const reported = new Set<string>();

  function visit(node: string) {
    state.set(node, 1);
    stack.push(node);
    for (const next of graph.get(node) ?? []) {
      if (!graph.has(next)) continue;
      const nextState = state.get(next) ?? 0;
      if (nextState === 1) {
        const start = stack.indexOf(next);
        const loop = [...stack.slice(start), next];
        const key = loop.slice(0, -1).sort().join("|");
        if (!reported.has(key)) {
          reported.add(key);
          cycles.push(loop.join(" -> "));
        }
      } else if (nextState === 0) {
        visit(next);
      }
    }
    stack.pop();
    state.set(node, 2);
  }

  for (const node of [...graph.keys()].sort()) {
    if ((state.get(node) ?? 0) === 0) visit(node);
  }
  return cycles;
}

function isBrowserCompatible(unit: string, file: string) {
  switch (unit) {
    case "apps/desktop":
      return file.startsWith("src/");
    case "apps/docs":
    case "apps/web":
      return !file.startsWith("src/server/") && !/\.server\.[cm]?[jt]sx?$/.test(file);
    case "packages/auth":
    case "packages/i18n":
      return !/^src\/(?:server|proxy)(?:[./]|$)/.test(file);
    case "packages/rpc":
      return !/^src\/server(?:[./]|$)/.test(file);
    case "packages/ui":
      return file !== "src/vite.ts";
    default:
      return ["packages/contract", "packages/protocol"].includes(unit);
  }
}

function isServerImport(spec: string) {
  if (isBuiltin(spec) || spec.startsWith("node:") || spec.startsWith("bun:")) return true;
  return [
    "bun",
    "@earendil-works/pi-agent-core",
    "@earendil-works/pi-ai",
    "@earendil-works/pi-schema",
    "postgres",
    "drizzle-orm",
    "@voidmix/drizzle",
    "@voidmix/intl/server",
    "@kipivo/agent",
    "@kipivo/auth/proxy",
    "@kipivo/auth/server",
    "@kipivo/config",
    "@kipivo/db",
    "@kipivo/i18n/server",
    "@kipivo/rpc/server",
    "@orpc/server",
    "@tanstack/react-start/server",
    "better-auth/minimal",
    "better-auth/adapters",
    "@kipivo/ui/vite",
  ].some((name) => spec === name || spec.startsWith(name + "/"));
}

function hasEntry(pkg: Manifest, spec: string) {
  const key = "." + spec.slice(pkg.name.length);
  if (typeof pkg.exports === "string") return key === ".";
  return Object.hasOwn(pkg.exports ?? {}, key);
}

function parseModule(file: string, source: string) {
  const { program, errors } = parseSync(file, source);
  if (errors[0]) throw new Error(`${file}: ${errors[0].message}`);
  const imports = new Map<Node, string>();
  type ImportNode = Extract<
    Node,
    {
      type:
        | "ImportDeclaration"
        | "ExportNamedDeclaration"
        | "ExportAllDeclaration"
        | "ImportExpression"
        | "TSImportType"
        | "TSExternalModuleReference"
        | "CallExpression";
    }
  >;

  function visit(node: ImportNode) {
    const specifier =
      node.type === "CallExpression"
        ? node.arguments[0]
        : node.type === "TSExternalModuleReference"
          ? node.expression
          : node.source;
    if (specifier?.type === "Literal" && typeof specifier.value === "string") {
      imports.set(node, specifier.value);
    } else if (specifier?.type === "TemplateLiteral" && !specifier.expressions.length) {
      const value = specifier.quasis[0]?.value.cooked;
      if (value != null) imports.set(node, value);
    }
  }

  new Visitor({
    ImportDeclaration: visit,
    ExportNamedDeclaration: visit,
    ExportAllDeclaration: visit,
    ImportExpression: visit,
    TSImportType: visit,
    TSExternalModuleReference: visit,
    CallExpression(node) {
      if (node.callee.type === "Identifier" && node.callee.name === "require") visit(node);
    },
  }).visit(program);
  return { program, imports };
}

function isIgnoredSourceFile(file: string) {
  return (
    /\.(test|spec)\.[^.]+$/.test(file) ||
    file.includes("/test-support/") ||
    file === "src/routeTree.gen.ts" ||
    file === "src/bindings.gen.ts"
  );
}

function isTypeOnlyImportNode(node: Node) {
  return (
    node.type === "TSImportType" ||
    ("importKind" in node && node.importKind === "type") ||
    ("exportKind" in node && node.exportKind === "type")
  );
}

function validateManifestDependencies({
  manifest,
  pkg,
  unit,
  packages,
  errors,
}: Workspace & Project) {
  const declared = new Set<string>();
  for (const section of manifestDependencySections) {
    const production = section !== "devDependencies";
    for (const [name, version] of Object.entries(pkg[section] ?? {})) {
      if (production) declared.add(name);
      if (scriptOnlyDevDependencies.has(name) && (production || unit !== "apps/desktop")) {
        errors.push(`${manifest}: keep "${name}" limited to root/desktop script devDependencies`);
      }
      if (!name.startsWith("@kipivo/")) {
        if (packages.has(name) || version.startsWith("workspace:")) {
          errors.push(`${manifest}: forbidden dependency "${name}"`);
        }
        continue;
      }
      if (production && !dependencies[unit]?.includes(name.slice("@kipivo/".length))) {
        errors.push(`${manifest}: forbidden dependency "${name}"`);
      }
      if (version !== "workspace:*") {
        errors.push(`${manifest}: use workspace:* for "${name}"`);
      }
    }
  }
  return declared;
}

// Only translation adapters may read the shared data outside their workspace.
function isCatalogImport({ dir, unit, file }: Source, resolved: string) {
  const name = path.relative(path.resolve(dir, "../.."), resolved).split(path.sep).join("/");
  const catalog = /^locales\/[\w-]+\/(common|desktop|web)\.json$/.exec(name)?.[1];
  if (!catalog) return false;
  if (unit === "packages/i18n" && file === "src/catalog.ts") return catalog !== "desktop";
  return unit === "apps/desktop" && file.startsWith("src/i18n/") && catalog !== "web";
}

function validateLocalImport(context: Source, { node, spec }: { node: Node; spec: string }) {
  const { dir, unit, file, fullPath, location, browser, program, localDeps, unitRules, errors } =
    context;
  const resolved = resolveLocalImport(fullPath, spec);
  const target = path.relative(dir, resolved);
  if (target === ".." || target.startsWith(`..${path.sep}`) || path.isAbsolute(target)) {
    if (node.type === "ImportDeclaration" && isCatalogImport(context, resolved)) return;
    errors.push(`${location}: use a public package entry instead of "${spec}"`);
    return;
  }
  const local = target.split(path.sep).join("/");
  if (!isTypeOnlyImportNode(node) && local !== file) localDeps.add(local);
  if (
    browser &&
    !isBrowserCompatible(unit, local) &&
    !(
      (unit === "apps/web" || unit === "apps/docs") &&
      isRouteHandlerImport(file, local, node, program)
    )
  ) {
    errors.push(`${location}: keep the server adapter out of browser code`);
  }
  for (const rule of unitRules) {
    if (rule.match(file) && rule.forbidLocal?.(local)) {
      errors.push(`${location}: forbidden local import "${local}" (${rule.reason})`);
    }
  }
}

function validateExternalImport(context: Source, spec: string) {
  const { unit, file, location, browser, packages, declared, unitRules, errors } = context;
  if (packages.has(spec.split("/")[0]!)) {
    errors.push(`${location}: applications cannot be imported as packages`);
  }
  const workspace = spec.match(/^@kipivo\/[^/]+/)?.[0];
  if (workspace && !declared.has(workspace)) {
    errors.push(`${location}: undeclared dependency "${workspace}"`);
  } else if (workspace && packages.has(workspace) && !hasEntry(packages.get(workspace)!, spec)) {
    errors.push(`${location}: use a public package entry instead of "${spec}"`);
  }
  const entry = workspace && expectedEntries[unit]?.[workspace];
  const proxy = spec === "@kipivo/auth/proxy" && (unit === "apps/api" || unit === "apps/web");
  if (entry && spec !== entry && !proxy) {
    errors.push(`${location}: use ${entry} instead of "${spec}"`);
  }
  if (spec === "@kipivo/i18n/web" && unit !== "apps/web") {
    errors.push(`${location}: use the current application's message catalog instead of "${spec}"`);
  }
  if (spec.startsWith("@tauri-apps/")) {
    errors.push(`${location}: Tauri imports are not used in this Kipivo workspace ("${spec}")`);
  }
  const pkgRoot = spec.startsWith("@") ? spec.split("/", 2).join("/") : spec.split("/", 1)[0]!;
  if (scriptOnlyDevDependencies.has(pkgRoot)) {
    errors.push(
      `${location}: keep "${pkgRoot}" inside workspace/desktop scripts, not "${unit}/src"`,
    );
  }
  if (browser && isServerImport(spec)) {
    errors.push(`${location}: runtime-specific import "${spec}"`);
  }
  for (const rule of unitRules) {
    if (rule.match(file) && rule.forbidExternal?.(spec)) {
      errors.push(`${location}: forbidden import "${spec}" (${rule.reason})`);
    }
  }
}

function validateUnitSources({ dir, unit, packages, declared, errors }: Unit) {
  const visited = new Set<string>();
  const localGraph = new Map<string, Set<string>>();
  const unitRules = layeringRules[unit] ?? [];

  for (const relative of globSync("src/**/*.{js,mjs,cjs,jsx,ts,mts,cts,tsx}", { cwd: dir })) {
    const fullPath = realpathSync.native(path.join(dir, relative));
    const file = path.relative(dir, fullPath).split(path.sep).join("/");
    if (!file.startsWith("src/")) {
      errors.push(`${unit}/${relative}: keep source files inside the package source directory`);
      continue;
    }
    if (visited.has(file)) continue;
    visited.add(file);
    if (isIgnoredSourceFile(file)) continue;

    const localDeps = new Set<string>();
    localGraph.set(file, localDeps);
    const parsed = parseModule(file, readFileSync(fullPath, "utf8"));
    const sourceContext = {
      dir,
      unit,
      file,
      fullPath,
      location: `${unit}/${file}`,
      browser: isBrowserCompatible(unit, file),
      program: parsed.program,
      localDeps,
      packages,
      declared,
      unitRules,
      errors,
    };

    for (const [node, raw] of parsed.imports) {
      const spec = raw.split("?", 1)[0]!;
      if (spec.startsWith(".") || path.isAbsolute(spec)) {
        validateLocalImport(sourceContext, { node, spec });
      } else {
        validateExternalImport(sourceContext, spec);
      }
    }
  }

  for (const cycle of findImportCycles(localGraph)) {
    errors.push(`${unit}: circular module import (${cycle})`);
  }
}

function collectWorkspaceDependencies(pkg: Manifest) {
  const deps = new Set<string>();
  for (const section of manifestDependencySections) {
    for (const [name, version] of Object.entries(pkg[section] ?? {})) {
      if (name.startsWith("@kipivo/") || String(version).startsWith("workspace:")) {
        deps.add(name);
      }
    }
  }
  return deps;
}

function validateDockerPrunedWorkspaces(root: string, manifests: Workspace[], errors: string[]) {
  const unitByName = new Map<string, string>();
  const pkgByUnit = new Map<string, Manifest>();
  for (const { manifest, pkg } of manifests) {
    const unit = path.dirname(manifest).split(path.sep).join("/");
    unitByName.set(pkg.name, unit);
    pkgByUnit.set(unit, pkg);
  }

  for (const dockerfile of globSync("docker/Dockerfile.*", { cwd: root }).sort()) {
    const lines = readFileSync(path.join(root, dockerfile), "utf8").split(/\r?\n/);
    const copiedManifestUnits = new Set<string>();
    const copiedSourceUnits = new Set<string>();
    let seenBunInstall = false;

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (/^RUN\s+bun\s+install\b/.test(line)) {
        seenBunInstall = true;
        continue;
      }
      const copyMatch = line.match(/^COPY\s+(?:--\S+\s+)*(\S+)\s+(\S+)$/);
      if (!copyMatch) continue;
      const src = copyMatch[1]!.replace(/\/+$/, "");
      if (!seenBunInstall && src.endsWith("/package.json")) {
        const unit = src.slice(0, -"/package.json".length);
        if (pkgByUnit.has(unit)) copiedManifestUnits.add(unit);
      } else if (seenBunInstall && pkgByUnit.has(src)) {
        copiedSourceUnits.add(src);
      }
    }

    if (!seenBunInstall) continue;

    for (const unit of copiedManifestUnits) {
      const pkg = pkgByUnit.get(unit)!;
      for (const depName of collectWorkspaceDependencies(pkg)) {
        const depUnit = unitByName.get(depName);
        if (depUnit && !copiedManifestUnits.has(depUnit)) {
          errors.push(
            `${dockerfile}: pruned workspace "${unit}" requires "${depUnit}/package.json" before bun install`,
          );
        }
      }
    }

    for (const unit of copiedSourceUnits) {
      if (!copiedManifestUnits.has(unit)) {
        errors.push(
          `${dockerfile}: copied workspace "${unit}" must copy "${unit}/package.json" before bun install`,
        );
      }
    }
  }
}

export function checkWorkspaceArchitecture(root: string) {
  const errors = checkRustWorkspace(root);
  const manifests: Workspace[] = globSync("{apps,packages}/*/package.json", { cwd: root }).map(
    (manifest) => ({
      manifest,
      pkg: JSON.parse(readFileSync(path.join(root, manifest), "utf8")),
    }),
  );
  const packages = new Map(manifests.map(({ pkg }) => [pkg.name, pkg]));

  for (const { manifest, pkg } of manifests) {
    const unit = path.dirname(manifest).split(path.sep).join("/");
    const expectedName = (unit.startsWith("apps/") ? "" : "@kipivo/") + path.basename(unit);
    if (pkg.name !== expectedName) errors.push(`${manifest}: expected name "${expectedName}"`);
    if (!dependencies[unit]) {
      errors.push(`${unit}: register allowed dependencies in scripts/architecture-checks/run.ts`);
      continue;
    }
    const declared = validateManifestDependencies({ manifest, pkg, unit, packages, errors });
    const dir = realpathSync.native(path.join(root, unit));
    validateUnitSources({ dir, unit, packages, declared, errors });
  }
  validateDockerPrunedWorkspaces(root, manifests, errors);
  return errors;
}

export function runArchitectureChecks(root = path.resolve(import.meta.dirname, "../..")) {
  const errors = checkWorkspaceArchitecture(root);
  if (errors.length) {
    console.error(errors.join("\n"));
    process.exitCode = 1;
    return false;
  }
  console.log("Architecture checks passed.");
  return true;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runArchitectureChecks();
}
