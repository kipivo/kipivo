import { globSync, readFileSync, realpathSync } from "node:fs";
import { isBuiltin } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseSync, Visitor } from "oxc-parser";
import { desktopBindings, desktopImportError, importsInvoke, nativeReexports } from "./desktop.mjs";
import { resolveLocalImport } from "./resolve.mjs";
import { isRouteHandlerImport } from "./web.mjs";

// Allowed production dependencies, without the @kipivo/ prefix.
const dependencies = {
  "apps/api": ["auth", "contract", "db", "protocol"],
  "apps/cli": ["agent", "client", "contract", "link", "protocol", "daemon"],
  "apps/desktop": ["auth", "client", "i18n", "ui"],
  "apps/relay": ["protocol"],
  "apps/web": ["auth", "contract", "i18n", "ui"],
  "packages/agent": [],
  "packages/auth": ["db"],
  "packages/client": ["contract", "protocol"],
  "packages/contract": [],
  "packages/core": ["protocol"],
  "packages/daemon": ["agent", "core", "link", "protocol"],
  "packages/db": [],
  "packages/i18n": [],
  "packages/link": ["protocol"],
  "packages/protocol": [],
  "packages/tsconfig": [],
  "packages/ui": [],
};

const expectedEntries = {
  "apps/cli": { "@kipivo/agent": "@kipivo/agent/local" },
  "packages/daemon": { "@kipivo/agent": "@kipivo/agent/local" },
  "apps/api": { "@kipivo/auth": "@kipivo/auth/server", "@kipivo/contract": "@kipivo/contract/api" },
  "apps/desktop": { "@kipivo/auth": "@kipivo/auth/client/desktop" },
  "apps/web": { "@kipivo/auth": "@kipivo/auth/client", "@kipivo/contract": "@kipivo/contract/api" },
};

function isBrowserCompatible(unit, file) {
  switch (unit) {
    case "apps/web":
      return !file.startsWith("src/server/") && !/\.server\.[cm]?[jt]sx?$/.test(file);
    case "packages/auth":
    case "packages/i18n":
      return !/^src\/(?:server|proxy)(?:[./]|$)/.test(file);
    case "packages/ui":
      return file !== "src/vite.ts";
    default:
      return ["apps/desktop", "packages/client", "packages/contract", "packages/protocol"].includes(
        unit,
      );
  }
}

function isServerImport(spec) {
  if (isBuiltin(spec) || spec.startsWith("node:") || spec.startsWith("bun:")) return true;
  return [
    "bun",
    "@kipivo/link",
    "@earendil-works/pi-agent-core",
    "@earendil-works/pi-ai",
    "@earendil-works/pi-schema",
    "postgres",
    "drizzle-orm",
    "@voidmix/drizzle",
    "@voidmix/intl/server",
    "@kipivo/auth/proxy",
    "@kipivo/db",
    "@kipivo/i18n/server",
    "@orpc/server",
    "@tanstack/react-start/server",
    "better-auth/minimal",
    "better-auth/adapters",
    "@kipivo/ui/vite",
  ].some((name) => spec === name || spec.startsWith(name + "/"));
}

function hasEntry(pkg, spec) {
  const key = "." + spec.slice(pkg.name.length);
  if (typeof pkg.exports === "string") return key === ".";
  return Object.hasOwn(pkg.exports ?? {}, key);
}

function parseModule(file, source) {
  const { program, errors } = parseSync(file, source);
  if (errors.length) throw new Error(`${file}: ${errors[0].message}`);
  const imports = new Map();

  function visit(node) {
    const specifier = node.source ?? node.arguments?.[0] ?? node.expression;
    if (typeof specifier?.value === "string") {
      imports.set(node, specifier.value);
    } else if (specifier?.type === "TemplateLiteral" && !specifier.expressions.length) {
      imports.set(node, specifier.quasis[0].value.cooked);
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
      if (node.callee.name === "require") visit(node);
    },
  }).visit(program);
  return { program, imports };
}

export function checkWorkspaceArchitecture(root) {
  const errors = [];
  const manifests = globSync("{apps,packages}/*/package.json", { cwd: root }).map((manifest) => ({
    manifest,
    pkg: JSON.parse(readFileSync(path.join(root, manifest), "utf8")),
  }));
  const packages = new Map(manifests.map(({ pkg }) => [pkg.name, pkg]));
  for (const { manifest, pkg } of manifests) {
    const unit = path.dirname(manifest).split(path.sep).join("/");
    const dir = realpathSync.native(path.join(root, unit));
    const isApp = unit.startsWith("apps/");
    const expected = (isApp ? "" : "@kipivo/") + path.basename(unit);
    if (pkg.name !== expected) errors.push(`${manifest}: expected name "${expected}"`);
    if (!dependencies[unit]) {
      errors.push(`${unit}: register allowed dependencies in scripts/architecture-checks/run.mjs`);
      continue;
    }

    const declared = new Set();
    for (const section of [
      "dependencies",
      "optionalDependencies",
      "peerDependencies",
      "devDependencies",
    ]) {
      for (const [name, version] of Object.entries(pkg[section] ?? {})) {
        const production = section !== "devDependencies";
        if (production) declared.add(name);
        if (!name.startsWith("@kipivo/")) {
          if (
            packages.has(name) ||
            version.startsWith("workspace:") ||
            (production && unit === "packages/core")
          ) {
            errors.push(`${manifest}: forbidden dependency "${name}"`);
          }
          continue;
        }
        if (production && !dependencies[unit].includes(name.slice("@kipivo/".length))) {
          errors.push(`${manifest}: forbidden dependency "${name}"`);
        }
        if (version !== "workspace:*") {
          errors.push(`${manifest}: use workspace:* for "${name}"`);
        }
      }
    }

    const visited = new Set();
    for (const relative of globSync("src/**/*.{js,mjs,cjs,jsx,ts,mts,cts,tsx}", { cwd: dir })) {
      const fullPath = realpathSync.native(path.join(dir, relative));
      const file = path.relative(dir, fullPath).split(path.sep).join("/");
      if (!file.startsWith("src/")) {
        errors.push(`${unit}/${relative}: keep source files inside the package src directory`);
        continue;
      }
      if (visited.has(file)) continue;
      visited.add(file);
      if (
        /\.(test|spec)\.[^.]+$/.test(file) ||
        file.includes("/test-support/") ||
        file === "src/routeTree.gen.ts"
      )
        continue;
      const browser = isBrowserCompatible(unit, file);
      const location = `${unit}/${file}`;
      const module = parseModule(file, readFileSync(fullPath, "utf8"));
      for (const [node, raw] of module.imports) {
        const spec = raw.split("?", 1)[0];
        if (spec.startsWith(".") || path.isAbsolute(spec)) {
          const resolved = resolveLocalImport(fullPath, spec);
          const target = path.relative(dir, resolved);
          const local = target.split(path.sep).join("/");
          if (target === ".." || target.startsWith(`..${path.sep}`) || path.isAbsolute(target)) {
            errors.push(`${location}: use a public package entry instead of "${spec}"`);
          } else if (unit === "apps/desktop") {
            // Preserve the resolved identity when tracing aliases and re-exports below.
            if (desktopBindings.has(local)) module.imports.set(node, local);
            const problem = desktopImportError(file, local);
            if (problem) errors.push(`${location}: ${problem} ("${spec}")`);
          } else if (
            browser &&
            !isBrowserCompatible(unit, local) &&
            !(unit === "apps/web" && isRouteHandlerImport(file, local, node, module.program))
          ) {
            errors.push(`${location}: keep the server adapter out of browser code`);
          }
          continue;
        }
        if (packages.has(spec.split("/")[0])) {
          errors.push(`${location}: applications cannot be imported as packages`);
        }
        const workspace = spec.match(/^@kipivo\/[^/]+/)?.[0];
        if (workspace && !declared.has(workspace)) {
          errors.push(`${location}: undeclared dependency "${workspace}"`);
        } else if (
          workspace &&
          packages.has(workspace) &&
          !hasEntry(packages.get(workspace), spec)
        ) {
          errors.push(`${location}: use a public package entry instead of "${spec}"`);
        }
        const entry = expectedEntries[unit]?.[workspace];
        const proxy = spec === "@kipivo/auth/proxy" && (unit === "apps/api" || unit === "apps/web");
        if (entry && spec !== entry && !proxy) {
          errors.push(`${location}: use ${entry} instead of "${spec}"`);
        }
        if (
          (spec === "@kipivo/i18n/web" && unit !== "apps/web") ||
          (spec === "@kipivo/i18n/desktop" && unit !== "apps/desktop")
        ) {
          errors.push(
            `${location}: use the current application's message catalog instead of "${spec}"`,
          );
        }
        if (
          unit === "apps/cli" &&
          workspace === "@kipivo/daemon" &&
          !(node.type === "ImportExpression" && file === "src/commands/serve.ts")
        ) {
          errors.push(`${location}: only commands/serve.ts may dynamically import @kipivo/daemon`);
        }
        if (unit === "packages/core" && workspace !== "@kipivo/protocol") {
          errors.push(`${location}: inject "${spec}" through a Core port`);
        }
        if (
          unit === "apps/desktop" &&
          workspace === "@kipivo/auth" &&
          !/^src\/lib\/account[./]/.test(file)
        ) {
          errors.push(`${location}: use the desktop account adapter for authentication`);
        }
        if (
          unit === "apps/desktop" &&
          spec.startsWith("@tauri-apps/") &&
          !file.startsWith("src/lib/")
        ) {
          errors.push(`${location}: import "${spec}" only in desktop src/lib/ adapters`);
        }
        if (
          (browser && isServerImport(spec)) ||
          (unit !== "apps/desktop" && spec.startsWith("@tauri-apps/"))
        ) {
          errors.push(`${location}: runtime-specific import "${spec}"`);
        }
      }
      if (unit === "apps/desktop" && file.startsWith("src/lib/")) {
        const exposed = nativeReexports(module);
        for (const spec of exposed) {
          errors.push(`${location}: expose a desktop operation instead of re-exporting "${spec}"`);
        }
        if (!desktopBindings.has(file)) {
          for (const [node, spec] of module.imports) {
            if (!exposed.has(spec) && importsInvoke(node, spec)) {
              errors.push(`${location}: use the generated commands instead of a raw Tauri invoke`);
            }
          }
        }
      }
    }
  }
  return errors;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const errors = checkWorkspaceArchitecture(path.resolve(import.meta.dirname, "../.."));
  if (errors.length) {
    console.error(errors.join("\n"));
    process.exitCode = 1;
  } else {
    console.log("Architecture checks passed.");
  }
}
