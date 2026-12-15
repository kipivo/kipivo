import { defineConfig } from "@playwright/test";
import mygo from "./apps/desktop/mygo.json" with { type: "json" };

export default defineConfig({
  testDir: "./e2e",
  workers: 1,
  reporter: "list",
  use: { baseURL: mygo.devUrl, viewport: { width: 980, height: 750 } },
  webServer: {
    command: "bun run --cwd apps/desktop dev:web",
    url: mygo.devUrl,
    reuseExistingServer: false,
    timeout: 60000,
  },
});
