import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: ["apps/api", { test: { name: "tools", include: ["tools/**/*.test.ts"] } }],
  },
});
