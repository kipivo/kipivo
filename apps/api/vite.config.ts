import { resolve } from "node:path";
import { nitro } from "nitro/vite";
import { defineConfig, loadEnv } from "vite";
import { fixedPort } from "../../tools/vite-port.ts";
import { apiEnv, loadApiEnv } from "./src/env.ts";
import { API_PORT } from "./src/port.ts";

export function loadApiServeEnv(
  mode: string,
  envDir: string,
  runtimeEnv: Record<string, string | undefined> = process.env,
) {
  // Vite matches prefixes. Forward only exact preset keys, after validation.
  const apiEnvKeys = Object.keys(apiEnv.server);
  const loaded = loadEnv(mode, envDir, apiEnvKeys);
  const values = Object.fromEntries(apiEnvKeys.map((key) => [key, runtimeEnv[key] ?? loaded[key]]));
  loadApiEnv(values);
  for (const [key, value] of Object.entries(values)) {
    if (runtimeEnv[key] === undefined && value !== undefined) runtimeEnv[key] = value;
  }
}

export default defineConfig(({ command, mode }) => {
  if (command === "serve" && !process.env.VITEST) {
    // Nitro reads server settings from process.env before Vite loads its client environment.
    loadApiServeEnv(mode, resolve(import.meta.dirname, "../.."));
  }

  return {
    plugins: [
      fixedPort(API_PORT),
      nitro({
        preset: "bun",
        serverEntry: "./src/index.ts",
        plugins: ["./src/database.ts"],
      }),
    ],
    server: {
      host: "127.0.0.1",
      cors: false,
    },
    preview: {
      host: "127.0.0.1",
      cors: false,
    },
  };
});
