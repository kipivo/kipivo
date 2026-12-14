import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ALLOWED_WORKSPACE_DEPS = {
  "apps/desktop": new Set([
    "@kipivo/auth",
    "@kipivo/features",
    "@kipivo/i18n",
    "@kipivo/ui",
    "@kipivo/client",
    "@kipivo/contract",
    "@kipivo/protocol",
  ]),
  "apps/mobile": new Set([
    "@kipivo/auth",
    "@kipivo/features",
    "@kipivo/i18n",
    "@kipivo/ui",
    "@kipivo/client",
    "@kipivo/contract",
    "@kipivo/protocol",
  ]),
  "apps/cli": new Set([
    "@kipivo/client",
    "@kipivo/contract",
    "@kipivo/link",
    "@kipivo/protocol",
    "@kipivo/daemon", // Restricted to src/commands/serve.ts at source level
  ]),
  "apps/web": new Set([
    "@kipivo/auth",
    "@kipivo/i18n",
    "@kipivo/ui",
    "@kipivo/contract",
    "@kipivo/protocol",
  ]),
  "apps/api": new Set([
    "@kipivo/auth",
    "@kipivo/db",
    "@kipivo/contract",
    "@kipivo/link",
    "@kipivo/protocol",
  ]),
  "packages/daemon": new Set([
    "@kipivo/context",
    "@kipivo/core",
    "@kipivo/storage",
    "@kipivo/contract",
    "@kipivo/link",
    "@kipivo/protocol",
  ]),
  "packages/i18n": new Set([]),
  "packages/features": new Set([
    "@kipivo/i18n",
    "@kipivo/ui",
    "@kipivo/client",
    "@kipivo/protocol",
  ]),
  "packages/client": new Set(["@kipivo/contract", "@kipivo/protocol", "@kipivo/link"]),
  "packages/contract": new Set(["@kipivo/protocol"]),
  "packages/auth": new Set(["@kipivo/protocol"]),
  "packages/context": new Set(["@kipivo/protocol"]),
  "packages/core": new Set(["@kipivo/protocol"]),
  "packages/storage": new Set(["@kipivo/protocol"]),
  "packages/db": new Set(["@kipivo/protocol"]),
  "packages/link": new Set(["@kipivo/protocol"]),
  "packages/ui": new Set([]),
  "packages/protocol": new Set([]),
  "packages/test-kit": new Set([
    "@kipivo/protocol",
    "@kipivo/auth",
    "@kipivo/context",
    "@kipivo/core",
    "@kipivo/storage",
    "@kipivo/contract",
    "@kipivo/client",
    "@kipivo/link",
  ]),
};

const DAEMON_LAYER_DEPS = {
  shared: new Set(["shared"]),
  adapters: new Set(["adapters", "shared"]),
  bot: new Set(["bot", "adapters", "shared"]),
  assistant: new Set(["assistant", "adapters", "shared"]),
  runtime: new Set(["runtime", "bot", "assistant", "adapters", "shared"]),
};

const STORAGE_LAYER_DEPS = {
  core: new Set(["core"]),
  bot: new Set(["bot"]),
  assistant: new Set(["assistant"]),
};
const BOT_QUERY_IMPORTS = new Map([
  [
    "src/bot/bot-store.ts",
    new Set(["@voidmix/drizzle/sqlite/query", "drizzle-orm", "drizzle-orm/node-sqlite"]),
  ],
  ["src/bot/bot-tables.ts", new Set(["drizzle-orm/sqlite-core"])],
]);
const STORAGE_ROOT_FILES = new Set([
  "index.ts",
  "schema.ts",
  "sqlite-storage.ts",
  "slices.ts",
  "backup-export.ts",
]);

// The SQLite composition root owns the connection, not a second copy of each repository API.
const STORAGE_LIFECYCLE = new Set(["constructor", "close", "backupTo", "runInTransaction"]);
function checkStorageShape(unit, file, source, errors) {
  const label = `[${unit}/${file}]`;
  if (unit === "packages/storage" && file === "src/sqlite-storage.ts") {
    for (const [, method] of source.matchAll(
      /^  (?:public )?(?:async )?(\w+)(?:<[^>]+>)?\s*\(/gm,
    )) {
      if (!STORAGE_LIFECYCLE.has(method))
        errors.push(`${label} Move ${method} into its repository (ADR-016).`);
    }
  }
  const repository =
    unit === "packages/storage" && /^src\/(core|assistant)\/[\w-]+-store\.ts$/.test(file);
  const port = unit === "packages/core" && file === "src/ports/storage.ts";
  const sqlRepository =
    unit === "packages/storage" && /^src\/(core|assistant|bot)\/[\w-]+\.ts$/.test(file);
  if (sqlRepository) {
    for (const [, , sql] of source.matchAll(/\.prepare\(\s*([`"'])([\s\S]*?)\1\s*,?\s*\)/g)) {
      if (sql.split("?").length > 2) {
        errors.push(`${label} Use named SQLite parameters for multi-value statements (ADR-016).`);
        break;
      }
    }
  }
  if (!repository && !port) return;
  // Match typed positional parameters, ignoring commas in a destructured input.
  for (const [, method, params] of source.matchAll(
    /^  (?:public )?(?:async )?(\w+)\s*\(([^()]*)\)/gm,
  )) {
    if (method === "constructor" || params.trimStart().startsWith("{")) continue;
    const positions = [...params.matchAll(/(?:^|,)\s*\w+\??\s*:\s*([\w.]+)/g)];
    if (
      positions.length >= 3 ||
      (positions.length === 2 && positions.every(([, type]) => type === "string"))
    )
      errors.push(`${label} Use a named input for ${method} (ADR-016).`);
  }
}

const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"]);

function listWorkspaceUnits(rootDir) {
  const units = [];
  for (const group of ["apps", "packages"]) {
    const groupDir = path.join(rootDir, group);
    if (!fs.existsSync(groupDir)) continue;
    for (const entry of fs.readdirSync(groupDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const pkgJsonPath = path.join(groupDir, entry.name, "package.json");
      if (!fs.existsSync(pkgJsonPath)) continue;
      units.push({
        key: `${group}/${entry.name}`,
        dir: path.join(groupDir, entry.name),
        pkgJsonPath,
      });
    }
  }
  return units;
}

function listSourceFiles(dir) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name === "target") {
      continue;
    }
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listSourceFiles(fullPath));
    } else if (
      SOURCE_EXTENSIONS.has(path.extname(entry.name)) &&
      !entry.name.includes(".test.") &&
      !entry.name.includes(".spec.")
    ) {
      results.push(fullPath);
    }
  }
  return results;
}

function extractImportSpecifiers(sourceText) {
  const specs = [];
  const patterns = [
    /(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']/g,
    /import\s*\(\s*["']([^"']+)["']\s*\)/g,
  ];
  for (const pattern of patterns) {
    for (const match of sourceText.matchAll(pattern)) {
      if (match[1]) specs.push(match[1]);
    }
  }
  return specs;
}

function packageRootFromSpecifier(specifier) {
  if (!specifier.startsWith("@kipivo/")) return null;
  const parts = specifier.split("/");
  return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : null;
}

export function checkWorkspaceArchitecture(rootDir) {
  const errors = [];
  const units = listWorkspaceUnits(rootDir);

  for (const unit of units) {
    const allowed = ALLOWED_WORKSPACE_DEPS[unit.key];
    if (!allowed) {
      errors.push(
        `[${unit.key}] Undeclared workspace unit. Register dependency boundaries in tools/architecture-checks/run.mjs (ADR-004).`,
      );
      continue;
    }

    const pkg = JSON.parse(fs.readFileSync(unit.pkgJsonPath, "utf8"));
    if (
      unit.key.startsWith("apps/") &&
      typeof pkg.name === "string" &&
      pkg.name.startsWith("@kipivo/")
    ) {
      errors.push(
        `[${unit.key}] App package.json name must not use @kipivo/ scope (got "${pkg.name}").`,
      );
    }
    const depSections = ["dependencies", "peerDependencies", "optionalDependencies"];
    for (const section of depSections) {
      const deps = pkg[section] ?? {};
      for (const depName of Object.keys(deps)) {
        if (depName.startsWith("@kipivo/") && !allowed.has(depName)) {
          errors.push(
            `[${unit.key}] package.json (${section}) illegally depends on "${depName}". Allowed: [${[...allowed].join(", ")}]`,
          );
        }
      }
    }

    const srcDir = path.join(unit.dir, "src");
    for (const filePath of listSourceFiles(srcDir)) {
      const relFile = path.relative(unit.dir, filePath).replaceAll(path.sep, "/");
      const content = fs.readFileSync(filePath, "utf8");
      const specifiers = extractImportSpecifiers(content);
      checkStorageShape(unit.key, relFile, content, errors);
      if (
        unit.key === "packages/daemon" &&
        !relFile.startsWith("src/runtime/") &&
        !relFile.endsWith(".test.ts") &&
        specifiers.includes("@kipivo/storage") &&
        /\bSqliteStorage\b/.test(content)
      ) {
        errors.push(
          `[${unit.key}/${relFile}] Only runtime may depend on SqliteStorage. Use a domain storage slice (ADR-016).`,
        );
      }

      for (const spec of specifiers) {
        if (
          unit.key === "packages/storage" &&
          /^(?:@voidmix\/drizzle|drizzle-orm|drizzle-kit|better-sqlite3|sqlite3)(?:\/|$)/.test(
            spec,
          ) &&
          !BOT_QUERY_IMPORTS.get(relFile)?.has(spec)
        ) {
          errors.push(
            `[${unit.key}/${relFile}] Forbidden storage adapter "${spec}". Only BotStore may use SQLite query helpers (ADR-002).`,
          );
        }

        if (spec.includes("/apps/") || spec.startsWith("../apps/")) {
          errors.push(
            `[${unit.key}/${relFile}] Relative import into apps/* is forbidden: "${spec}"`,
          );
        }

        const pkgRoot = packageRootFromSpecifier(spec);
        if (pkgRoot && !allowed.has(pkgRoot)) {
          errors.push(`[${unit.key}/${relFile}] Forbidden @kipivo import "${spec}"`);
        }

        if (
          unit.key === "apps/cli" &&
          pkgRoot === "@kipivo/daemon" &&
          relFile !== "src/commands/serve.ts"
        ) {
          errors.push(
            `[${unit.key}/${relFile}] Only apps/cli/src/commands/serve.ts may dynamically import @kipivo/daemon (ADR-006).`,
          );
        }

        if (
          (unit.key === "apps/web" || unit.key === "apps/desktop" || unit.key === "apps/mobile") &&
          (spec === "@kipivo/auth/server" || spec.startsWith("@kipivo/auth/server/"))
        ) {
          errors.push(
            `[${unit.key}/${relFile}] Client apps cannot import @kipivo/auth/server (apps/api only).`,
          );
        }

        if (unit.key === "apps/web" && spec === "@kipivo/contract/core") {
          errors.push(
            `[${unit.key}/${relFile}] apps/web may only import @kipivo/contract/api, never @kipivo/contract/core (ADR-008).`,
          );
        }

        if (unit.key === "apps/mobile") {
          if (
            spec === "react-dom" ||
            spec.startsWith("react-dom/") ||
            spec.endsWith("/web") ||
            spec.includes("/web/") ||
            spec === "@kipivo/i18n/desktop" ||
            spec === "@kipivo/link/node" ||
            spec.startsWith("@kipivo/link/node/")
          ) {
            errors.push(
              `[${unit.key}/${relFile}] apps/mobile cannot import Web/DOM or Node-only entrypoints: "${spec}" (ADR-007).`,
            );
          }
        }

        if (unit.key === "packages/core") {
          if (
            spec.startsWith("node:") ||
            spec.startsWith("bun:") ||
            spec === "bun" ||
            spec.startsWith("@earendil-works/")
          ) {
            errors.push(
              `[${unit.key}/${relFile}] packages/core must stay pure and use ports/ instead of "${spec}" (ADR-004, ADR-015).`,
            );
          }
        }

        if (unit.key === "packages/protocol") {
          if (spec.startsWith("node:") || spec.startsWith("bun:") || spec === "bun") {
            errors.push(
              `[${unit.key}/${relFile}] packages/protocol must be runtime-agnostic, forbidden import "${spec}".`,
            );
          }
        }

        if (unit.key === "packages/context" && relFile !== "src/node.ts") {
          if (spec.startsWith("node:") || spec.startsWith("bun:") || spec === "bun") {
            errors.push(
              `[${unit.key}/${relFile}] packages/context core compiler must stay runtime-agnostic (put fs I/O in src/node.ts): "${spec}".`,
            );
          }
        }

        if (unit.key === "packages/daemon" && spec.startsWith(".")) {
          const srcRel = relFile.replace(/^src\//, "");
          if (srcRel !== "index.ts") {
            const sourceLayer = srcRel.split("/")[0];
            const allowedLayers = DAEMON_LAYER_DEPS[sourceLayer];
            if (!allowedLayers) {
              errors.push(
                `[${unit.key}/${relFile}] Source files in packages/daemon/src must live under one of [${Object.keys(DAEMON_LAYER_DEPS).join(", ")}] (except src/index.ts).`,
              );
            } else {
              const targetAbs = path.resolve(path.dirname(filePath), spec);
              const targetRel = path.relative(srcDir, targetAbs).replaceAll(path.sep, "/");
              const targetLayer = targetRel.split("/")[0];
              if (targetRel === "index.js" || targetRel === "index.ts") {
                errors.push(
                  `[${unit.key}/${relFile}] Internal daemon modules must not import the root barrel "${spec}".`,
                );
              } else if (!allowedLayers.has(targetLayer)) {
                errors.push(
                  `[${unit.key}/${relFile}] Illegal daemon layer dependency "${sourceLayer}" -> "${targetLayer}" via "${spec}". Allowed: [${[...allowedLayers].join(", ")}].`,
                );
              }
            }
          }
        }

        if (
          ["apps/desktop", "apps/web"].includes(unit.key) &&
          relFile.startsWith("src/stores/") &&
          relFile.endsWith(".ts")
        ) {
          const target = spec.startsWith(".")
            ? path
                .relative(srcDir, path.resolve(path.dirname(filePath), spec))
                .replaceAll(path.sep, "/")
            : "";
          if (
            (target &&
              (!/^(stores|lib)\//.test(target) ||
                target.endsWith(".tsx") ||
                fs.existsSync(path.resolve(path.dirname(filePath), spec + ".tsx")))) ||
            (/^(react|react-dom|zustand)(\/|$)/.test(spec) && spec !== "zustand/vanilla") ||
            spec.startsWith("@tauri-apps/") ||
            spec === "@kipivo/ui" ||
            spec.startsWith("@kipivo/ui/")
          ) {
            errors.push(
              `[${unit.key}/${relFile}] Vanilla stores cannot depend on views or adapters: "${spec}".`,
            );
          }
        }

        if (unit.key === "apps/desktop" && relFile.startsWith("src/lib/")) {
          if (
            spec === "react" ||
            spec.startsWith("react/") ||
            spec === "react-dom" ||
            spec.startsWith("react-dom/") ||
            spec.startsWith("@tauri-apps/")
          ) {
            errors.push(
              `[${unit.key}/${relFile}] apps/desktop/src/lib must stay pure TS (no React/DOM/Tauri): "${spec}".`,
            );
          } else if (spec.startsWith(".")) {
            const targetAbs = path.resolve(path.dirname(filePath), spec);
            const targetRel = path.relative(srcDir, targetAbs).replaceAll(path.sep, "/");
            if (!targetRel.startsWith("lib/")) {
              errors.push(
                `[${unit.key}/${relFile}] apps/desktop/src/lib cannot depend on outer UI/adapter layers: "${spec}".`,
              );
            }
          }
        }

        if (unit.key === "packages/storage" && spec.startsWith(".")) {
          const srcRel = relFile.replace(/^src\//, "");
          if (!STORAGE_ROOT_FILES.has(srcRel)) {
            const sourceLayer = srcRel.split("/")[0];
            const allowedLayers = STORAGE_LAYER_DEPS[sourceLayer];
            if (!allowedLayers) {
              errors.push(
                `[${unit.key}/${relFile}] Source files in packages/storage/src must live under one of [${Object.keys(STORAGE_LAYER_DEPS).join(", ")}] (except root facade files).`,
              );
            } else {
              const targetAbs = path.resolve(path.dirname(filePath), spec);
              const targetRel = path.relative(srcDir, targetAbs).replaceAll(path.sep, "/");
              const targetLayer = targetRel.split("/")[0];
              if (!allowedLayers.has(targetLayer)) {
                errors.push(
                  `[${unit.key}/${relFile}] Illegal storage layer dependency "${sourceLayer}" -> "${targetLayer}" via "${spec}". Allowed: [${[...allowedLayers].join(", ")}].`,
                );
              }
            }
          }
        }
      }
    }
  }

  return errors;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const errors = checkWorkspaceArchitecture(repoRoot);
  if (errors.length > 0) {
    console.error("Architecture boundary check failed:");
    for (const err of errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }
  console.log("Architecture boundary check passed.");
}
