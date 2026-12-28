import { createHash } from "node:crypto";
import { globSync, readFileSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { migrationsFolder } from "./migrations.js";

const snapshotCache = new Map<string, Promise<Blob | File>>();

function migrationsCacheKey(folder: string): string {
  const hash = createHash("sha256").update(folder);
  const files = globSync("**/*.{sql,json}", { cwd: folder }).sort();
  for (const rel of files) {
    hash.update("\0" + rel + "\0");
    hash.update(readFileSync(path.join(folder, rel)));
  }
  return hash.digest("hex");
}

function getMigratedSnapshot(folder: string): Promise<Blob | File> {
  const key = migrationsCacheKey(folder);
  let cached = snapshotCache.get(key);
  if (!cached) {
    cached = (async () => {
      const seed = new PGlite();
      try {
        await migrate(drizzle({ client: seed }), { migrationsFolder: folder });
        return await seed.dumpDataDir("none");
      } finally {
        await seed.close();
      }
    })();
    cached.catch(() => {
      if (snapshotCache.get(key) === cached) snapshotCache.delete(key);
    });
    snapshotCache.set(key, cached);
  }
  return cached;
}

export async function createTestDatabase() {
  const snapshot = await getMigratedSnapshot(migrationsFolder);
  const pglite = await PGlite.create({ loadDataDir: snapshot });
  try {
    const pgliteDb = drizzle({ client: pglite });
    return {
      db: pgliteDb,
      pgliteDb,
      pglite,
      async exec(sqlText: string) {
        await pglite.exec(sqlText);
      },
      async close() {
        await pglite.close();
      },
    };
  } catch (error) {
    await pglite.close();
    throw error;
  }
}
