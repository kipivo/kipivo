import { fileURLToPath } from "node:url";
import { createPgClient, type PgDatabaseHandle } from "@voidmix/drizzle/pg";
import { postgresUrl } from "./env";

export type Database = PgDatabaseHandle;
export const migrationsFolder = fileURLToPath(new URL("../drizzle", import.meta.url));

export function openDatabase(url: string | undefined) {
  const parsed = postgresUrl.safeParse(url);
  if (!parsed.success) {
    throw new Error("DATABASE_URL must be a PostgreSQL URL");
  }
  return createPgClient({ url: parsed.data });
}
