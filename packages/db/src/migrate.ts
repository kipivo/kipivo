import { envs } from "./env";
import { migrationsFolder, openDatabase } from "./index";

const { DATABASE_URL } = envs();
const client = openDatabase(DATABASE_URL);
try {
  await client.migrate({ migrationsFolder, verifyConnection: true });
  console.log("Database migrations applied.");
} finally {
  await client.close();
}
