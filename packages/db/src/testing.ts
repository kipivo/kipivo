import { createTestPg } from "@voidmix/drizzle/testing/pg";
import { defineEnv } from "@voidmix/env";
import { postgresUrl } from "./env";
import { migrationsFolder } from "./index";

export function readTestDatabaseUrl(runtimeEnv: Record<string, string | undefined> = process.env) {
  const { TEST_DATABASE_URL } = defineEnv({
    runtimeEnv,
    server: {
      TEST_DATABASE_URL: postgresUrl
        .refine((value) => URL.parse(value)?.pathname === "/kipivo_test")
        .optional(),
    },
  });
  return TEST_DATABASE_URL;
}

export function createTestDatabase() {
  return createTestPg({ migrationsFolder });
}
