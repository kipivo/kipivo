import { createPgClient, type PgDatabaseHandle } from "@voidmix/drizzle/pg";
export { databaseEnv } from "@kipivo/config/database";

export type Database = PgDatabaseHandle;

export function openDatabase(url: string) {
  return createPgClient({ url });
}

// Fail when the runtime role cannot read the migrated schema, without loading any user data.
export async function checkDatabaseReady(db: Database) {
  await db.execute(`
    select 1 from "user"
    union all select 1 from "session"
    union all select 1 from "account"
    union all select 1 from "verification"
    union all select 1 from "device_code"
    union all select 1 from "user_preferences"
    union all select 1 from "provider_credentials"
    limit 0
  `);
}
