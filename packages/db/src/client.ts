import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createPgClient,
  runPgMigrations,
  type PgClient,
  type PgDatabaseHandle,
  type PgMigrateOptions,
  type PgMigrateResult,
} from "@voidmix/drizzle/pg";

/**
 * Driver-agnostic Drizzle v1 PostgreSQL database handle.
 * Works natively with `postgres.js` in production and PGlite in tests without unsafe casts.
 */
export type CloudDatabase = PgDatabaseHandle;

export const CLOUD_MIGRATIONS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../drizzle",
);

export type PostgresDbHandle = PgClient;

export interface CreatePostgresDbOptions {
  maxConnections?: number;
  idleTimeoutSeconds?: number;
  connectTimeoutSeconds?: number;
  prepare?: boolean;
}

export function createPostgresDb(
  connectionString: string,
  options: CreatePostgresDbOptions = {},
): PostgresDbHandle {
  return createPgClient({ url: connectionString, ...options });
}

/**
 * Runs controlled Drizzle Kit SQL migrations against PostgreSQL.
 * Both `PostgresDbHandle` and `CloudDatabase` use a transaction-level advisory lock
 * on the migration connection by default.
 */
export async function migratePostgresDb(
  target: PostgresDbHandle | CloudDatabase,
  optionsOrFolder:
    | string
    | (Omit<PgMigrateOptions, "migrationsFolder"> & {
        migrationsFolder?: string;
      }) = CLOUD_MIGRATIONS_DIR,
): Promise<PgMigrateResult> {
  const opts: PgMigrateOptions =
    typeof optionsOrFolder === "string"
      ? { migrationsFolder: optionsOrFolder }
      : {
          ...optionsOrFolder,
          migrationsFolder: optionsOrFolder.migrationsFolder ?? CLOUD_MIGRATIONS_DIR,
        };

  if ("migrate" in target) {
    return target.migrate(opts);
  }
  return runPgMigrations(target, opts);
}
