import tailwind from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import { voidmix } from "@voidmix/ui/vite";
import { nitro } from "nitro/vite";
import { defineConfig } from "vite";

export default defineConfig(({ command }) => ({
  // A running dev server can regenerate Voidmix scan.js during an SSR build.
  // Both production passes must read the same set of Tailwind candidates.
  cacheDir: command === "build" ? "node_modules/.vite-build" : "node_modules/.vite",
  plugins: [
    voidmix(),
    tailwind(),
    tanstackStart(),
    command === "build" &&
      nitro({
        preset: "node-server",
        prerender: { routes: ["/"], failOnError: true },
      }),
    react(),
  ],
  server: {
    host: "127.0.0.1",
    port: 1420,
    strictPort: true,
    proxy: {
      "/api": { target: "http://127.0.0.1:3001" },
    },
  },
  clearScreen: false,
}));
