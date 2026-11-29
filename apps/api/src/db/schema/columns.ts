import { timestamp, uuid } from "drizzle-orm/pg-core";

export const time = (name: string) => timestamp(name, { withTimezone: true });
export const id = () =>
  uuid("id")
    .primaryKey()
    .$defaultFn(() => Bun.randomUUIDv7());
