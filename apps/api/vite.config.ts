import { nitro } from "nitro/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [
    nitro({
      preset: "node-server",
      serverDir: false,
      serverEntry: "./src/server.ts",
    }),
  ],
  server: {
    host: "127.0.0.1",
    port: 3001,
    strictPort: true,
  },
});
