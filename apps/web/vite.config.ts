import tailwind from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import { defineEnv, z } from "@voidmix/env";
import { voidmix } from "@voidmix/ui/vite";
import { nitro } from "nitro/vite";
import { defineConfig } from "vite";
import { loadWebEnv } from "./src/lib/env.server.ts";

const { NITRO_PRESET: nitroPreset } = defineEnv({
  server: { NITRO_PRESET: z.string().trim().default("node-server") },
});

function devProxy() {
  const target = loadWebEnv().API_UPSTREAM_URL;
  return { "/api": { target }, "/rpc": { target } };
}

const noStore = { headers: { "cache-control": "no-store" } };
const privateDocument = {
  headers: {
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
  },
};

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
        preset: nitroPreset,
        cloudflare: {
          deployConfig: false,
          nodeCompat: true,
        },
        routeRules: {
          "/assets/**": {
            headers: {
              "cache-control": "public, max-age=31536000, immutable",
              "x-content-type-options": "nosniff",
            },
          },
          "/": noStore,
          "/download": noStore,
          "/sign-in": privateDocument,
          "/sign-up": privateDocument,
          "/forgot-password": privateDocument,
          "/reset-password": privateDocument,
          "/desktop-sign-in": privateDocument,
          "/mobile-sign-in": privateDocument,
          "/cli-sign-in": privateDocument,
          "/oauth/consent": privateDocument,
          "/devices": privateDocument,
        },
      }),
    react(),
  ],
  server: {
    host: "127.0.0.1",
    port: 3000,
    strictPort: true,
    proxy: command === "serve" ? devProxy() : undefined,
  },
}));
