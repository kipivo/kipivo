import { createTestPg } from "@voidmix/drizzle/testing/pg";
import { migrationsFolder } from "./migrations.ts";

export function createTestDatabase() {
  return createTestPg({ migrationsFolder });
}
