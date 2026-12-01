import { defineEnv, type RuntimeEnv } from "@kipivo/env";
import { z } from "zod";

export const localDatabaseUrl = "postgres://kipivo:kipivo@127.0.0.1:5432/kipivo";

const schema = z
  .object({
    DATABASE_URL: z
      .string()
      .optional()
      .refine((value) => {
        if (!value?.trim()) return true;
        const url = URL.parse(value);
        return url?.protocol === "postgres:" || url?.protocol === "postgresql:";
      }),
    NODE_ENV: z.string().optional(),
  })
  .refine(({ DATABASE_URL, NODE_ENV }) => !!DATABASE_URL?.trim() || NODE_ENV !== "production", {
    path: ["DATABASE_URL"],
  });

export function readDatabaseEnv(runtimeEnv: RuntimeEnv) {
  const env = defineEnv({ schema, runtimeEnv });
  return { databaseUrl: env.DATABASE_URL?.trim() ? env.DATABASE_URL : localDatabaseUrl };
}
