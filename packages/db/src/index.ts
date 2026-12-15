import { fileURLToPath } from "node:url";
import {
  createPgClient,
  type CreatePgClientOptions,
  type PgDatabaseHandle,
} from "@voidmix/drizzle/pg";
import { postgresUrl } from "./env";

export { deleteUserAccount, loginMethods, removeLoginMethod } from "./login-methods";

export type Database = PgDatabaseHandle;
export type OpenDatabaseOptions = Omit<CreatePgClientOptions, "url">;
export const migrationsFolder = fileURLToPath(new URL("../drizzle", import.meta.url));
export {
  deleteUserPreference,
  getUserPreference,
  putUserPreference,
  type PutPreferenceResult,
  type SyncedPreferenceState,
  type SyncedTheme,
} from "./preferences";

export function openDatabase(url: string | undefined, options?: OpenDatabaseOptions) {
  const parsed = postgresUrl.safeParse(url);
  if (!parsed.success) {
    throw new Error("DATABASE_URL must be a PostgreSQL URL");
  }
  return createPgClient({ ...options, url: parsed.data });
}
