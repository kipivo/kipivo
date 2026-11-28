import { migrate } from "drizzle-orm/bun-sql/migrator";
import type { Db } from "./index";
import { connectDb, localDatabaseUrl } from "./index";

export function migrateDb(db: Db) {
  return migrate(db, { migrationsFolder: new URL("../../drizzle/", import.meta.url).pathname });
}

if (import.meta.main) {
  const url =
    process.env.DATABASE_URL || (process.env.NODE_ENV !== "production" && localDatabaseUrl);
  if (!url) throw new Error("DATABASE_URL is required in production");
  const { db, close } = connectDb(url);
  try {
    await migrateDb(db);
  } finally {
    await close();
  }
}
