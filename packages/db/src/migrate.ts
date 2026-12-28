import { createEnv } from "@voidmix/env";
import { databaseEnv, openDatabase } from "./index.js";
import { migrationsFolder } from "./migrations.js";

if (process.versions.bun && !process.execArgv.includes("--no-env-file")) {
  throw new Error("Use bun run db:migrate or pass --no-env-file with an explicit DATABASE_URL.");
}
if (process.argv.length > 2) throw new Error("The migration entry point takes no arguments.");

const { DATABASE_URL } = createEnv(databaseEnv);
const client = openDatabase(DATABASE_URL);
try {
  await client.migrate({ migrationsFolder, verifyConnection: true });
  console.log("Database migrations applied.");
} finally {
  await client.close();
}
