import { nitro } from "nitro/vite";
import { defineConfig } from "vite";

const nitroPreset = process.env.NITRO_PRESET ?? "node-server";

export default defineConfig({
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
  server: {
    host: "127.0.0.1",
    port: 3001,
    strictPort: true,
  },
});
