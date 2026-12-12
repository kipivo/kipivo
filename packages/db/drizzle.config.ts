import { defineEnv, env } from "@voidmix/env";
import { createDrizzleConfig } from "@voidmix/drizzle/kit";

const { DATABASE_URL } = defineEnv({
  server: {
    DATABASE_URL: env
      .url()
      .refine((value) => /^postgres(ql)?:\/\/\/?[^/?#]/i.test(value))
      .default("postgres://postgres:postgres@127.0.0.1:5432/kipivo"),
  },
});

export default createDrizzleConfig({
  dialect: "postgresql",
  schema: "./src/schema.ts",
  out: "./drizzle",
  url: DATABASE_URL,
});
