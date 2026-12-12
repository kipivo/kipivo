import tailwind from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import { voidmix } from "@voidmix/ui/vite";
import { nitro } from "nitro/vite";
import { defineConfig } from "vite";

const nitroPreset = process.env.NITRO_PRESET ?? "node-server";

const noStore = { headers: { "cache-control": "no-store" } };
const privateDocument = {
  headers: {
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
  },
};

export default defineConfig(({ command }) => ({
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
    proxy: {
      "/api": { target: "http://127.0.0.1:3001" },
      "/rpc": { target: "http://127.0.0.1:3001" },
    },
  },
}));
