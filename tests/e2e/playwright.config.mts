import { defineConfig, devices } from "@playwright/test";
import { resolve } from "node:path";

const origin = `http://localhost:${process.env.KIPIVO_E2E_PORT ?? "4173"}`;

export default defineConfig({
  testDir: ".",
  outputDir: "../../test-results/e2e",
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  forbidOnly: Boolean(process.env.CI),
  use: {
    ...devices["Desktop Chrome"],
    reducedMotion: "reduce",
    baseURL: origin,
    trace: "retain-on-failure",
  },
  webServer: {
    cwd: resolve(import.meta.dirname, "../.."),
    command: "bun tests/e2e/server.ts",
    url: origin,
    timeout: 240_000,
    reuseExistingServer: false,
    gracefulShutdown: { signal: "SIGTERM", timeout: 10_000 },
    stdout: "pipe",
    stderr: "pipe",
  },
});
