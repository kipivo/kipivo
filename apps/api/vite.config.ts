import { defineEnv, z } from "@voidmix/env";
import { nitro } from "nitro/vite";
import { defineConfig } from "vite";
import { loadApiEnv } from "./src/env.ts";

const { NITRO_PRESET: nitroPreset } = defineEnv({
  server: { NITRO_PRESET: z.string().trim().default("node-server") },
});

function devServer() {
  const { host, port } = loadApiEnv();
  return { host, port, strictPort: true };
}

export default defineConfig(({ command }) => ({
  plugins: [
    nitro({
      preset: nitroPreset,
      serverDir: false,
      serverEntry: "./src/server.ts",
      cloudflare: {
        deployConfig: false,
        nodeCompat: true,
      },
    }),
  ],
  server: command === "serve" ? devServer() : undefined,
}));
