import { resolve } from "node:path";
import { versionDefines } from "@kipivo/config/deployment";
import { applyServiceEnv, serviceKeys, docsListener } from "@kipivo/config/env";
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import mdx from "fumadocs-mdx/vite";
import { nitro } from "nitro/vite";
import { defineConfig, loadEnv } from "vite";
import router from "./tsr.config.json" with { type: "json" };

export default defineConfig(({ command, mode }) => {
  if (command === "serve") {
    const loaded = loadEnv(mode, resolve(import.meta.dirname, "../.."), serviceKeys("docs"));
    applyServiceEnv("docs", process.env, loaded);
  }
  return {
    define: versionDefines(command === "build"),
    cacheDir: command === "build" ? "node_modules/.vite-build" : "node_modules/.vite",
    plugins: [
      mdx(),
      tailwindcss(),
      tanstackStart({ router }),
      command === "build" && nitro({ preset: "bun" }),
      react(),
    ],
    server: {
      ...docsListener(command === "serve" ? process.env : {}),
      strictPort: true,
    },
    resolve: {
      alias: {
        "@docs": resolve(import.meta.dirname, "src"),
      },
    },
  };
});
