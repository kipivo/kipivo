import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";

/**
 * Strongly-typed Drizzle v1 PostgreSQL database handle.
 * Compatible with `drizzle-orm/postgres-js` in production and `drizzle-orm/pglite` in tests.
 */
export type CloudDatabase = PostgresJsDatabase;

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
