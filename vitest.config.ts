import { globSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { defineConfig } from "vitest/config";

const root = import.meta.dirname;
const scripts = resolve(root, "scripts");

// Inline projects share the test settings without loading the apps' Vite build plugins.
const projects = globSync("{apps,packages}/*/package.json", { cwd: root }).map((path) => {
  const manifest = resolve(root, path);
  const { name } = JSON.parse(readFileSync(manifest, "utf8")) as { name: string };
  return {
    root: dirname(manifest),
    test: {
      name,
      // PGlite startup and password hashing can take longer on CI workers.
      ...(name === "api" && { testTimeout: 30_000, hookTimeout: 30_000 }),
    },
  };
});

export default defineConfig({
  envDir: false,
  test: {
    env: { NODE_ENV: "test" },
    include: ["src/**/*.test.{ts,tsx}", "scripts/**/*.test.mjs"],
    projects: [
      { root: scripts, test: { name: "scripts", include: ["**/*.test.mjs"] } },
      ...projects,
    ],
    // PGlite reads SQL from disk, outside Vite's import graph.
    watchTriggerPatterns: [
      {
        pattern: /\/packages\/db\/drizzle\/[^/]+\/migration\.sql$/,
        testsToRun: () => globSync("apps/api/src/**/*.test.{ts,tsx}", { cwd: root }),
      },
    ],
    coverage: {
      provider: "v8",
      // Vitest resolves globs from the workspace or each --project root.
      include: [
        "{apps,packages}/*/src/**/*.{ts,tsx}",
        "{apps,packages}/*/scripts/**/*.mjs",
        "src/**/*.{ts,tsx}",
        "scripts/**/*.mjs",
        ...globSync("**/*.mjs", { cwd: scripts }).map((path) => path.replaceAll("\\", "/")),
      ],
      exclude: ["**/*.test.*", "**/test-support/**", "**/*.gen.ts", "**/*.d.ts", "**/*.d.json.ts"],
      reporter: ["text-summary", "json-summary"],
      reportsDirectory: "coverage/vitest",
    },
    restoreMocks: true,
    unstubEnvs: true,
    unstubGlobals: true,
  },
});
