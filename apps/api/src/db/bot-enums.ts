import { pgEnum } from "drizzle-orm/pg-core";

export const dispatchSource = pgEnum("bot_dispatch_source", ["user", "external", "routine"]);
