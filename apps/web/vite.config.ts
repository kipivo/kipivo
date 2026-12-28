import { resolve } from "node:path";
import { versionDefines } from "@kipivo/config/deployment";
import { applyServiceEnv, serviceKeys } from "@kipivo/config/env";
import { serviceAddress } from "@kipivo/config/services";
import { voidmix } from "@kipivo/ui/vite";
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import { nitro } from "nitro/vite";
import { defineConfig, loadEnv } from "vite";
import router from "./tsr.config.json" with { type: "json" };

const publicDir = resolve(import.meta.dirname, "../../assets/brand/web");

export default defineConfig(({ command, mode }) => {
  if (command === "serve") {
    const loaded = loadEnv(mode, resolve(import.meta.dirname, "../.."), serviceKeys("web"));
    applyServiceEnv("web", process.env, loaded);
  }
  const { host, port } = serviceAddress("web", command === "serve" ? process.env : {});

  return {
    define: versionDefines(command === "build"),
    publicDir,
    // Keep Voidmix's Tailwind source scans separate during simultaneous builds and development.
    cacheDir: command === "build" ? "node_modules/.vite-build" : "node_modules/.vite",
    plugins: [
      voidmix(),
      tailwindcss(),
      tanstackStart({ router }),
      command === "build" && nitro({ preset: "bun", publicAssets: [{ dir: publicDir }] }),
      react(),
    ],
    server: { host, port, strictPort: true, cors: false },
  };
});
