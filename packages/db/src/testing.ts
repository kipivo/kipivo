import { createTestPg } from "@voidmix/drizzle/testing/pg";
import { migrationsFolder } from "./migrations.js";

export function createTestDatabase() {
  return createTestPg({ migrationsFolder });
}
