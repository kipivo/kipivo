import path from "node:path";
import { fileURLToPath } from "node:url";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";

/**
 * Strongly-typed Drizzle v1 PostgreSQL database handle.
 * Compatible with `drizzle-orm/postgres-js` in production and `drizzle-orm/pglite` in tests.
 */
export type CloudDatabase = PostgresJsDatabase;

export const CLOUD_MIGRATIONS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../drizzle",
);

export interface PostgresDbHandle {
  db: CloudDatabase;
  close: () => Promise<void>;
}

export interface CreatePostgresDbOptions {
  maxConnections?: number;
  idleTimeoutSeconds?: number;
}

export function createPostgresDb(
  connectionString: string,
  options: CreatePostgresDbOptions = {},
): PostgresDbHandle {
  const sqlClient = postgres(connectionString, {
    max: options.maxConnections ?? 10,
    idle_timeout: options.idleTimeoutSeconds ?? 20,
    prepare: true,
  });
  const db = drizzle({ client: sqlClient });
  return {
    db,
    async close() {
      await sqlClient.end({ timeout: 5 });
    },
  };
}

/**
 * Runs controlled Drizzle Kit SQL migrations against a PostgreSQL instance.
 * Intended for explicit migration steps/jobs (never concurrently on multi-replica boot).
 */
export async function migratePostgresDb(
  db: CloudDatabase,
  migrationsFolder: string = CLOUD_MIGRATIONS_DIR,
): Promise<void> {
  await migrate(db, { migrationsFolder });
}
