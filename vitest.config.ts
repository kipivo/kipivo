import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      "apps/api",
      "packages/email",
      { test: { name: "desktop", include: ["apps/desktop/**/__tests__/**/*.test.{ts,tsx}"] } },
      { test: { name: "tools", include: ["tools/**/*.test.ts"] } },
      { test: { name: "pi-worker", include: ["packages/pi-worker/src/**/*.test.ts"] } },
    ],
  },
});
