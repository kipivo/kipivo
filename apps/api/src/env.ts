import { databasePreset } from "@kipivo/db/env";
import { defineEnv, z } from "@voidmix/env";
import { listenerEnv } from "./port";

export const apiEnv = defineEnv({
  extends: [databasePreset],
  server: {
    ...listenerEnv.shape,
    BETTER_AUTH_URL: z.url(),
    BETTER_AUTH_SECRET: z.string().refine((value) => value.trim().length >= 32),
  },
});
