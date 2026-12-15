import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { fixedPort } from "../../tools/vite-port.ts";
import mygo from "./mygo.json" with { type: "json" };

export default defineConfig(({ isPreview }) => ({
  plugins: [
    // TanStack prerenders through a temporary Vite preview on an ephemeral port.
    !(isPreview && process.env.TSS_PRERENDERING === "true") &&
      fixedPort(Number(new URL(mygo.devUrl).port)),
    tailwindcss(),
    tanstackStart({
      // MyGo serves the prerendered entry and client assets without a JS server.
      prerender: { enabled: true, autoStaticPathsDiscovery: false, crawlLinks: false },
      pages: [{ path: "/" }, { path: "/login" }],
    }),
    react(),
  ],
  server: {
    host: "127.0.0.1",
    watch: { ignored: ["**/.mygo/**", "**/build/**", "**/dist/**"] },
    proxy: {
      "/api": {
        target: "http://127.0.0.1:3001",
        changeOrigin: true,
      },
    },
  },
  preview: {
    host: "127.0.0.1",
    proxy: {
      "/api": {
        target: "http://127.0.0.1:3001",
        changeOrigin: true,
      },
    },
  },
}));
