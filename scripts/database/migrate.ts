import "../workspace/private-env.js";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { databaseEnv } from "@kipivo/config/database";
import { loadEnv } from "vite";
import { readCheckout } from "../workspace/start.js";

const root = resolve(import.meta.dirname, "../..");

export function checkDatabaseInvocation() {
  // With automatic dotenv loading, Bun cannot distinguish a file from a shell override.
  if (process.versions.bun && !process.execArgv.includes("--no-env-file")) {
    throw new Error("Use bun run cli db or disable automatic dotenv loading with --no-env-file.");
  }
}

export function checkDevelopmentDatabase(directory: string, saved: string | undefined) {
  const development = loadEnv("development", directory, ["DATABASE_URL"]).DATABASE_URL;
  if (development !== saved) {
    throw new Error(
      "DATABASE_URL differs between root .env and API development. Check local overrides or explicitly export the intended DATABASE_URL for db:migrate.",
    );
  }
}

export function migrationTarget(directory: string) {
  checkDatabaseInvocation();
  let url = process.env.DATABASE_URL;
  if (url === undefined) {
    url = readCheckout(resolve(directory, ".env")).DATABASE_URL;
    checkDevelopmentDatabase(directory, url);
  }
  const parsed = databaseEnv.server.DATABASE_URL.safeParse(url);
  if (!parsed.success)
    throw new Error("Set DATABASE_URL to an explicit PostgreSQL migration target.");
  return parsed.data;
}

export function runMigrations(url = migrationTarget(root)) {
  const result = spawnSync("bun", ["--no-env-file", "packages/db/src/migrate.ts"], {
    cwd: root,
    env: { ...process.env, DATABASE_URL: url },
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error("Database migration failed.");
}
