import { resolve } from "node:path";
import { voidmix } from "@kipivo/ui/vite";
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import { defineEnv, env } from "@voidmix/env";
import { nitro } from "nitro/vite";
import { defineConfig, loadEnv } from "vite";
import router from "./tsr.config.json" with { type: "json" };

const publicDir = resolve(import.meta.dirname, "../../assets/brand/web");

export default defineConfig(({ command, mode }) => {
  if (command === "serve") {
    const keys = ["API_UPSTREAM_URL", "WEB_PORT", "WEB_TRUSTED_PROXY_IPS"];
    const values = loadEnv(mode, resolve(import.meta.dirname, "../.."), keys);
    for (const key of keys) {
      if (values[key] !== undefined) process.env[key] ??= values[key];
    }
  }
  const { WEB_PORT } = defineEnv({ server: { WEB_PORT: env.port(3100) } });

  return {
    publicDir,
    // Keep Voidmix's Tailwind source scans separate during simultaneous builds and development.
    cacheDir: command === "build" ? "node_modules/.vite-build" : "node_modules/.vite",
    plugins: [
      voidmix(),
      tailwindcss(),
      tanstackStart({ router }),
      command === "build" && nitro({ preset: "node-server", publicAssets: [{ dir: publicDir }] }),
      react(),
    ],
    server: { host: "127.0.0.1", port: WEB_PORT, strictPort: true, cors: false },
  };
});
