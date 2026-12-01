import { approvalMode as approvalModeSchema } from "@kipivo/protocol";
import { pgEnum } from "drizzle-orm/pg-core";
import { timestamp, uuid } from "drizzle-orm/pg-core";

export const time = (name: string) => timestamp(name, { withTimezone: true });
export const id = () =>
  uuid("id")
    .primaryKey()
    .$defaultFn(() => Bun.randomUUIDv7());

export const approvalMode = pgEnum("approval_mode", approvalModeSchema.enum);
