import { globSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { normalizePath } from "vite";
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
  plugins: [
    {
      name: "kipivo:watch-migrations",
      configureVitest({ project, vitest }) {
        if (project.name !== "api" || !vitest.config.watch) return;
        // PGlite reads SQL from disk. Notify the fixture so Vitest follows its active importers.
        const fixture = normalizePath(resolve(project.config.root, "src/test-support/database.ts"));
        const { watcher } = vitest.vite;
        watcher.on("all", (_, file) => {
          if (/\/packages\/db\/drizzle\/[^/]+\/migration\.sql$/.test(normalizePath(file))) {
            watcher.emit("change", fixture);
          }
        });
      },
    },
  ],
  test: {
    env: { NODE_ENV: "test" },
    include: ["src/**/*.test.{ts,tsx}", "scripts/**/*.test.mjs"],
    projects: [
      { root: scripts, test: { name: "scripts", include: ["**/*.test.mjs"] } },
      {
        root: resolve(root, "crates/agent"),
        test: { name: "pi-tools", include: ["src/**/*.test.mjs"] },
      },
      ...projects,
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
