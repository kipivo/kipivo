import { resolve } from "node:path";
import { defineEnv, env } from "@voidmix/env";
import { nitro } from "nitro/vite";
import { defineConfig, loadEnv } from "vite";
import { apiEnvKeys } from "./src/env.js";
import { API_PORT } from "./src/port.js";

export default defineConfig(({ command, mode }) => {
  if (command === "serve") {
    const loaded = loadEnv(mode, resolve(import.meta.dirname, "../.."), apiEnvKeys);
    for (const key of apiEnvKeys) {
      if (loaded[key] !== undefined) process.env[key] ??= loaded[key];
    }
  }
  const { API_PORT: port } = defineEnv({ server: { API_PORT: env.port(API_PORT) } });
  return {
    plugins: [
      nitro({
        preset: "node-server",
        serverEntry: "./src/index.ts",
        plugins: ["./src/database.ts"],
      }),
    ],
    server: { host: "127.0.0.1", port, strictPort: true, cors: false },
  };
});
