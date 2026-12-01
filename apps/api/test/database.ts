import { SQL } from "bun";
import { connectDb, localDatabaseUrl } from "@kipivo/db/factory";
import { migrateDb } from "@kipivo/db/migrate";

const databaseUrl = () => process.env.TEST_DATABASE_URL ?? localDatabaseUrl;

async function createDatabase(source: string, templateName?: string) {
  const name = `kipivo_test_${Bun.randomUUIDv7().replaceAll("-", "")}`;
  const url = new URL(source);
  url.pathname = `/${name}`;
  const root = new SQL({ url: source, max: 1 });
  try {
    const template = templateName ? ` template "${templateName}"` : "";
    await root.unsafe(`create database "${name}"${template}`);
  } catch (error) {
    await root.close();
    throw error;
  }
  const { db, close } = connectDb(url.href);
  return {
    db,
    name,
    close,
    async drop() {
      try {
        await close();
        for (let attempt = 0; attempt < 10; attempt++) {
          try {
            await root.unsafe(
              attempt < 3
                ? `drop database if exists "${name}"`
                : `drop database if exists "${name}" with (force)`,
            );
            break;
          } catch (error) {
            const errno = (error as { errno?: string } | null)?.errno;
            if ((errno !== "55006" && errno !== "42501") || attempt === 9) throw error;
            await Bun.sleep(50 * (attempt + 1));
          }
        }
      } finally {
        await root.close();
      }
    },
  };
}

async function createMigratedDatabase(source: string, { forTemplate = false } = {}) {
  const database = await createDatabase(source);
  try {
    await migrateDb(database.db);
    // PostgreSQL requires the template to have no active connections before cloning it.
    if (forTemplate) await database.close();
    return database;
  } catch (error) {
    await database.drop();
    throw error;
  }
}

let template: { source: string; ready: ReturnType<typeof createMigratedDatabase> } | undefined;

export async function prepareTestDatabaseTemplate() {
  const source = databaseUrl();
  template ??= { source, ready: createMigratedDatabase(source, { forTemplate: true }) };
  await template.ready;
}

export async function dropTestDatabaseTemplate() {
  const database = await template?.ready.catch(() => undefined);
  await database?.drop();
  template = undefined;
}

export async function createTestDatabase() {
  const source = databaseUrl();
  return template?.source === source
    ? createDatabase(source, (await template.ready).name)
    : createMigratedDatabase(source);
}
