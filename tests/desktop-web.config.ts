import { resolve } from "node:path";
import { defineConfig } from "@playwright/test";

// The regular suite uses the same desktop port for the draft preview and simulated native host.
export default defineConfig({
  testMatch: "desktop-web.spec.ts",
  use: {
    baseURL: "http://127.0.0.1:1420",
    channel: process.env.PLAYWRIGHT_CHANNEL,
    locale: "en-US",
  },
  webServer: {
    command: "pnpm --filter desktop dev:web",
    cwd: resolve(import.meta.dirname, ".."),
    url: "http://127.0.0.1:3100/api/health",
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
