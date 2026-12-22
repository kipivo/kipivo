import { randomBytes } from "node:crypto";
import { defineConfig } from "@playwright/test";
import isolatedAuth from "./scripts/workspace/isolated-auth.json" with { type: "json" };

const web = "http://127.0.0.1:4310";
const api = "http://127.0.0.1:4311";
const desktop = "http://127.0.0.1:1420";
const database = process.env.KIPIVO_E2E_DATABASE_URL;
const server = { reuseExistingServer: false, timeout: 120_000 };
const env = {
  // Empty values override both inherited settings and defaults loaded from .env.
  ...isolatedAuth,
  NITRO_HOST: "127.0.0.1",
  WEB_PORT: "4310",
  API_PORT: "4311",
  API_UPSTREAM_URL: api,
  BETTER_AUTH_URL: web,
  BETTER_AUTH_SECRET: "",
};

export default defineConfig({
  testDir: "./tests",
  forbidOnly: !!process.env.CI,
  workers: 2,
  use: { baseURL: web, channel: process.env.PLAYWRIGHT_CHANNEL },
  expect: { timeout: 10_000 },
  projects: [
    { name: "web", testMatch: "web.spec.ts" },
    {
      name: "desktop",
      testMatch: [
        "desktop.spec.ts",
        "desktop-agent.spec.ts",
        "desktop-workspace.spec.ts",
        "desktop-background.spec.ts",
      ],
      use: { baseURL: desktop, viewport: { width: 920, height: 620 } },
    },
  ],
  webServer: [
    {
      ...server,
      env: {
        ...env,
        NITRO_PORT: env.API_PORT,
        DATABASE_URL: database ?? "",
        BETTER_AUTH_SECRET: randomBytes(32).toString("base64url"),
      },
      command: database ? "pnpm start:api" : "pnpm dev:api",
      url: api + "/api/health",
    },
    {
      ...server,
      env: { ...env, NITRO_PORT: env.WEB_PORT },
      command: database ? "pnpm start:web" : "pnpm --filter web dev",
      url: web,
    },
    {
      ...server,
      env,
      command: database
        ? "pnpm --filter desktop exec vite preview --port 1420 --strictPort"
        : "pnpm dev:desktop-ui --port 1420",
      url: desktop,
    },
  ],
});
