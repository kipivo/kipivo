import { resolve } from "node:path";
import { postgresUrl } from "@kipivo/db/env";
import { emailPreset, loadEmailEnv } from "@kipivo/email/env";
import { z } from "@voidmix/env";
import { nitro } from "nitro/vite";
import { defineConfig, loadEnv } from "vite";
import { fixedPort } from "../../tools/vite-port.ts";
import { API_PORT, listenerEnv } from "./src/port.ts";

const serverSettingsSchema = z.object({
  DATABASE_URL: postgresUrl,
  BETTER_AUTH_URL: z.url(),
  BETTER_AUTH_SECRET: z.string().refine((value) => value.trim().length >= 32),
});

const allowedServerEnvKeys = new Set([
  ...Object.keys(listenerEnv.shape),
  ...Object.keys(emailPreset.server),
  "DATABASE_URL",
  "BETTER_AUTH_URL",
  "BETTER_AUTH_SECRET",
]);

export function loadApiServeEnv(
  mode: string,
  envDir: string,
  runtimeEnv: Record<string, string | undefined> = process.env,
) {
  const loaded = loadEnv(mode, envDir, [...allowedServerEnvKeys]);
  for (const [key, value] of Object.entries(loaded)) {
    if (allowedServerEnvKeys.has(key) && runtimeEnv[key] === undefined) {
      runtimeEnv[key] = value;
    }
  }

  const listener = listenerEnv.safeParse(runtimeEnv);
  if (!listener.success) {
    const keys = [...new Set(listener.error.issues.map((issue) => String(issue.path[0])))].join(
      ", ",
    );
    throw new Error(`API port is fixed at ${API_PORT}. Unset ${keys}.`);
  }

  const settings = serverSettingsSchema.safeParse(runtimeEnv);
  if (!settings.success) {
    const keys = [...new Set(settings.error.issues.map((issue) => String(issue.path[0])))].join(
      ", ",
    );
    throw new Error(`Invalid or missing API server settings: ${keys}.`);
  }
  loadEmailEnv(runtimeEnv);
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
