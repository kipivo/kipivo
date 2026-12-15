import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      "apps/api",
      "packages/email",
      { test: { name: "desktop", include: ["apps/desktop/**/__tests__/**/*.test.ts"] } },
      { test: { name: "tools", include: ["tools/**/*.test.ts"] } },
    ],
  },
});
