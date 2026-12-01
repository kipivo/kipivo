import { migrate } from "drizzle-orm/bun-sql/migrator";
import { fileURLToPath } from "node:url";
import { readDatabaseEnv } from "./env";
import { connectDb, type Db } from "./factory";

export function migrateDb(db: Db) {
  return migrate(db, { migrationsFolder: fileURLToPath(new URL("../drizzle/", import.meta.url)) });
}

export async function migrateFromEnvironment() {
  const { databaseUrl } = readDatabaseEnv(process.env);
  const { db, close } = connectDb(databaseUrl);
  try {
    await migrateDb(db);
  } finally {
    await close();
  }
}

if (import.meta.main) await migrateFromEnvironment();
