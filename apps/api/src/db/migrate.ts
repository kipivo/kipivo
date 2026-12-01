import { migrateFromEnvironment } from "@kipivo/db/migrate";

if (import.meta.main) await migrateFromEnvironment();
