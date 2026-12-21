import { createTestDatabase } from "@kipivo/db/testing";
import { test } from "vitest";

// Every test gets its own migrated PGlite instance, including filtered and repeated runs.
export const databaseTest = test.extend("database", async ({ onTestFinished }) => {
  const database = await createTestDatabase();
  onTestFinished(() => database.close());
  return database;
});
