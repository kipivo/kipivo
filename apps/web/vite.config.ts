import tailwind from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import { voidmix } from "@voidmix/ui/vite";
import { nitro } from "nitro/vite";
import { defineConfig } from "vite";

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
        preset: "node-server",
        routeRules: {
          "/assets/**": {
            headers: {
              "cache-control": "public, max-age=31536000, immutable",
              "x-content-type-options": "nosniff",
            },
          },
          "/": noStore,
          "/sign-in": privateDocument,
          "/sign-up": privateDocument,
          "/desktop-sign-in": privateDocument,
          "/mobile-sign-in": privateDocument,
          "/devices": privateDocument,
        },
      }),
    react(),
  ],
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    proxy: {
      "/api": { target: "http://127.0.0.1:8787" },
      "/rpc": { target: "http://127.0.0.1:8787" },
    },
  },
}));
