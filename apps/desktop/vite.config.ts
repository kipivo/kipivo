import tailwind from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import { voidmix } from "@voidmix/ui/vite";
import { nitro } from "nitro/vite";
import { defineConfig } from "vite";

export default defineConfig(({ command }) => ({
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
