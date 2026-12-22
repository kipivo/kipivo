import { createEnv } from "@voidmix/env";
import { databaseEnv, openDatabase } from "./index.js";
import { migrationsFolder } from "./migrations.js";

const { DATABASE_URL } = createEnv(databaseEnv);
const client = openDatabase(DATABASE_URL);
try {
  await client.migrate({ migrationsFolder, verifyConnection: true });
  console.log("Database migrations applied.");
} finally {
  await client.close();
}
