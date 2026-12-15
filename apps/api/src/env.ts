import { databaseEnv } from "@kipivo/db/env";
import { emailEnv, resolveEmailEnv } from "@kipivo/email/env";
import { createEnv, defineEnv, definePreset, EnvError, z } from "@voidmix/env";
import { API_PORT, listenerEnv } from "./port.ts";
import { resolveSocialProviders, socialEnv } from "./social-env.ts";

export const apiEnv = definePreset({
  id: "api",
  extends: [databaseEnv, listenerEnv, emailEnv, socialEnv],
  server: {
    BETTER_AUTH_URL: z.url(),
    BETTER_AUTH_SECRET: z.string().refine((value) => value.trim().length >= 32),
  },
});

export const envs = () => createEnv(apiEnv);

export function loadApiEnv(runtimeEnv?: Record<string, string | undefined>) {
  const source = runtimeEnv ?? process.env;
  // Voidmix treats blanks as absent, but Nitro reads the raw listener overrides.
  for (const key of Object.keys(listenerEnv.server)) {
    if (source[key]?.trim() === "") {
      throw new EnvError(`API port is fixed at ${API_PORT}. Unset ${key}.`);
    }
  }
  // Explicit inputs must stay isolated from the host environment.
  const settings = runtimeEnv ? defineEnv({ ...apiEnv, runtimeEnv }) : envs();
  const { PORT, DATABASE_URL, BETTER_AUTH_URL, BETTER_AUTH_SECRET } = settings;
  return {
    apiEnv: Object.freeze({ PORT, DATABASE_URL, BETTER_AUTH_URL, BETTER_AUTH_SECRET }),
    emailEnv: resolveEmailEnv(settings),
    socialProviders: resolveSocialProviders(settings),
  };
}
