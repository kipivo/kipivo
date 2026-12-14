import { resolve } from "node:path";
import { nitro } from "nitro/vite";
import { defineConfig, loadEnv } from "vite";
import { fixedPort } from "../../tools/vite-port.ts";
import { API_PORT, listenerEnv } from "./src/port.ts";

export default defineConfig(({ command, mode, isPreview }) => {
  if (command === "serve" && !isPreview) {
    // Nitro reads server settings from process.env before Vite loads its client environment.
    const envDir = resolve(import.meta.dirname, "../..");
    Object.assign(
      process.env,
      loadEnv(mode, envDir, [...Object.keys(listenerEnv.shape), "DATABASE_URL", "BETTER_AUTH_"]),
    );
    const listener = listenerEnv.safeParse(process.env);
    if (!listener.success) {
      const keys = listener.error.issues.map((issue) => issue.path[0]).join(", ");
      throw new Error(`API port is fixed at ${API_PORT}. Unset ${keys}.`);
    }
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
  };
});
