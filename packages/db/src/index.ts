import { createPgClient, type PgDatabaseHandle } from "@voidmix/drizzle/pg";
import { definePreset, z } from "@voidmix/env";

export type Database = PgDatabaseHandle;

export const databaseEnv = definePreset({
  id: "database",
  server: {
    DATABASE_URL: z.string().refine((value) => {
      const url = URL.parse(value);
      return url && ["postgres:", "postgresql:"].includes(url.protocol) && url.hostname !== "";
    }),
  },
});

export function openDatabase(url: string) {
  return createPgClient({ url });
}
