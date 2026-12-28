import { resolve } from "node:path";
import { versionDefines } from "@kipivo/config/deployment";
import { applyServiceEnv, serviceKeys, apiDevDefaults } from "@kipivo/config/env";
import { serviceAddress } from "@kipivo/config/services";
import { nitro } from "nitro/vite";
import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ command, mode }) => {
  if (command === "serve") {
    const loaded = loadEnv(mode, resolve(import.meta.dirname, "../.."), serviceKeys("api"));
    applyServiceEnv("api", process.env, loaded);
    // Nitro reads app-local dotenv files later. Keep the checkout's PGlite selection.
    process.env.DATABASE_URL ??= "";
    apiDevDefaults(process.env);
  }
  const { host, port } = serviceAddress("api", command === "serve" ? process.env : {});
  return {
    define: versionDefines(command === "build"),
    plugins: [
      nitro({
        preset: "bun",
        serverEntry: "./src/index.ts",
        plugins: ["./src/database.ts"],
      }),
    ],
    server: { host, port, strictPort: true, cors: false },
  };
});
