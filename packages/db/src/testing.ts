import { createTestPg } from "@voidmix/drizzle/testing/pg";
import { defineEnv } from "@voidmix/env";
import { eq, sql } from "drizzle-orm";
import { postgresUrl } from "./env";
import { type Database, migrationsFolder, openDatabase } from "./index";

export { eq };

export const TEST_DATABASE_NAME = "kipivo_test";

export interface TestDatabaseClient {
  readonly db: Database;
  close(): Promise<void>;
}

export interface OpenTestDatabaseOptions {
  runtimeEnv?: Record<string, string | undefined>;
  openExternal?: (url: string) => TestDatabaseClient;
  createMemory?: () => Promise<TestDatabaseClient>;
}

function isDedicatedTestDatabaseUrl(value: string) {
  if (value.includes("?") || value.includes("#")) return false;
  const url = URL.parse(value);
  return (
    url !== null &&
    url.pathname === `/${TEST_DATABASE_NAME}` &&
    url.search === "" &&
    url.hash === ""
  );
}

export function readTestDatabaseUrl(runtimeEnv: Record<string, string | undefined> = process.env) {
  if (runtimeEnv.TEST_DATABASE_URL !== undefined && runtimeEnv.TEST_DATABASE_URL.trim() === "") {
    throw new Error(
      `TEST_DATABASE_URL must target /${TEST_DATABASE_NAME} without query parameters`,
    );
  }
  const { TEST_DATABASE_URL } = defineEnv({
    runtimeEnv,
    server: {
      TEST_DATABASE_URL: postgresUrl.refine(isDedicatedTestDatabaseUrl).optional(),
    },
  });
  return TEST_DATABASE_URL;
}

export function createTestDatabase() {
  return createTestPg({ migrationsFolder });
}

function extractRows(result: unknown): unknown[] {
  if (Array.isArray(result)) return result;
  if (result && typeof result === "object" && "rows" in result && Array.isArray(result.rows)) {
    return result.rows;
  }
  return [];
}

export async function openTestDatabase(
  options: OpenTestDatabaseOptions = {},
): Promise<TestDatabaseClient> {
  const url = readTestDatabaseUrl(options.runtimeEnv);
  if (!url) {
    return (options.createMemory ?? createTestDatabase)();
  }

  const client = (options.openExternal ?? openDatabase)(url);
  try {
    const result = await client.db.execute<{ name: string }>(
      sql`select current_database() as name`,
      "objects",
    );
    const rows = extractRows(result);
    const current = (rows[0] as { name?: unknown } | undefined)?.name;
    if (current !== TEST_DATABASE_NAME) {
      throw new Error(
        `TEST_DATABASE_URL connected to unexpected database (expected ${TEST_DATABASE_NAME})`,
      );
    }
    return client;
  } catch (error) {
    await client.close();
    throw error;
  }
}
