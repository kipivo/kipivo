import { createTestDatabase } from "@kipivo/db/testing";
import { test } from "vitest";

// Every test gets its own migrated PGlite instance, including filtered and repeated runs.
export const databaseTest = test.extend("database", async ({ onTestFinished }) => {
  const database = await createTestDatabase();
  onTestFinished(() => database.close());
  return database;
});

// Leave reads and renewal working so that only the revocation attempt fails.
export async function blockSessionDeletion(
  database: Awaited<ReturnType<typeof createTestDatabase>>,
) {
  await database.exec(`
    CREATE FUNCTION block_delete() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'deletion unavailable'; END;
    $$ LANGUAGE plpgsql;
    CREATE TRIGGER block_delete BEFORE DELETE ON "session"
      FOR EACH ROW EXECUTE FUNCTION block_delete();
  `);
  return () => database.exec('DROP TRIGGER block_delete ON "session"');
}
