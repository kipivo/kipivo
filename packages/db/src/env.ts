import { createEnv, definePreset, z } from "@voidmix/env";

export const postgresUrl = z.string().refine((value) => {
  const url = URL.parse(value);
  return url && ["postgres:", "postgresql:"].includes(url.protocol) && url.hostname !== "";
});

export const databaseEnv = definePreset({
  server: { DATABASE_URL: postgresUrl },
});

export const envs = () => createEnv(databaseEnv);
