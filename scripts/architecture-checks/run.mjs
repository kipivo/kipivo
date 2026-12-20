import { globSync, readFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseSync, Visitor } from "oxc-parser";

// Allowed production dependencies, without the @kipivo/ prefix.
const dependencies = {
  "apps/api": ["auth", "contract", "db"],
  "apps/cli": ["client", "contract", "link", "protocol", "daemon"],
  "apps/desktop": ["client", "i18n", "ui"],
  "apps/web": ["auth", "contract", "i18n", "ui"],
  "packages/auth": ["db"],
  "packages/client": ["contract", "link", "protocol"],
  "packages/contract": [],
  "packages/core": ["protocol"],
  "packages/db": [],
  "packages/i18n": [],
  "packages/protocol": [],
  "packages/tsconfig": [],
  "packages/ui": [],
};

const expectedEntries = {
  "apps/api": { "@kipivo/auth": "@kipivo/auth/server", "@kipivo/contract": "@kipivo/contract/api" },
  "apps/web": { "@kipivo/auth": "@kipivo/auth/client", "@kipivo/contract": "@kipivo/contract/api" },
};

function isBrowserCompatible(unit, file) {
  switch (unit) {
    case "apps/web":
      return !file.endsWith(".server.ts");
    case "packages/auth":
      return file === "src/client.ts" || file.startsWith("src/client/");
    case "packages/i18n":
      return file !== "src/server.ts";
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
    "postgres",
    "drizzle-orm",
    "@voidmix/drizzle",
    "@voidmix/intl/server",
    "@kipivo/auth/proxy",
    "@kipivo/db",
    "@kipivo/i18n/server",
    "@orpc/server",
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

function visitImports(file, source, check) {
  const { program, errors } = parseSync(file, source);
  if (errors.length) throw new Error(`${file}: ${errors[0].message}`);

  function visit(node) {
    const specifier = node.source ?? node.arguments?.[0] ?? node.expression;
    if (typeof specifier?.value === "string") {
      check(specifier.value, node.type === "ImportExpression");
    } else if (specifier?.type === "TemplateLiteral" && !specifier.expressions.length) {
      check(specifier.quasis[0].value.cooked, node.type === "ImportExpression");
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
    const dir = path.join(root, unit);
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

    for (const relative of globSync("src/**/*.{js,mjs,cjs,jsx,ts,mts,cts,tsx}", { cwd: dir })) {
      const file = relative.split(path.sep).join("/");
      if (
        /\.(test|spec)\.[^.]+$/.test(file) ||
        file.includes("/test-support/") ||
        file === "src/routeTree.gen.ts"
      )
        continue;
      const fullPath = path.join(dir, file);
      const browser = isBrowserCompatible(unit, file);
      visitImports(file, readFileSync(fullPath, "utf8"), (raw, dynamic) => {
        const spec = raw.split("?", 1)[0];
        const location = `${unit}/${file}`;
        if (spec.startsWith(".") || path.isAbsolute(spec)) {
          const target = path.relative(dir, path.resolve(path.dirname(fullPath), spec));
          if (target === ".." || target.startsWith(`..${path.sep}`) || path.isAbsolute(target)) {
            errors.push(`${location}: use a public package entry instead of "${spec}"`);
          } else if (
            (unit === "packages/auth" || unit === "packages/i18n") &&
            browser &&
            /^src\/(?:server|proxy)(?:[./]|$)/.test(target.split(path.sep).join("/"))
          ) {
            errors.push(`${location}: keep the server adapter out of browser code`);
          }
          return;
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
        if (entry && spec !== entry && spec !== "@kipivo/auth/proxy") {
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
          !(dynamic && file === "src/commands/serve.ts")
        ) {
          errors.push(`${location}: only commands/serve.ts may dynamically import @kipivo/daemon`);
        }
        if (unit === "packages/core" && workspace !== "@kipivo/protocol") {
          errors.push(`${location}: inject "${spec}" through a Core port`);
        }
        if (
          (browser && isServerImport(spec)) ||
          (unit !== "apps/desktop" && spec.startsWith("@tauri-apps/"))
        ) {
          errors.push(`${location}: runtime-specific import "${spec}"`);
        }
      });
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
