import { createEnv, definePreset, EnvError, type InferEnv, z } from "@voidmix/env";
import type { SocialProviders } from "@kipivo/auth/server";

const value = z.string().trim().regex(/^\S+$/).optional();
export const socialEnv = definePreset({
  id: "social",
  server: {
    GOOGLE_CLIENT_ID: value,
    GOOGLE_CLIENT_SECRET: value,
    GITHUB_CLIENT_ID: value,
    GITHUB_CLIENT_SECRET: value,
  },
});

export const envs = () => createEnv(socialEnv);

export function resolveSocialProviders(
  env: Omit<InferEnv<typeof socialEnv>, "_schema">,
): SocialProviders {
  const providers: SocialProviders = {};
  for (const provider of ["google", "github"] as const) {
    const prefix = provider === "google" ? "GOOGLE" : "GITHUB";
    const clientId = env[`${prefix}_CLIENT_ID`];
    const clientSecret = env[`${prefix}_CLIENT_SECRET`];
    if (!clientId && !clientSecret) continue;
    if (!clientId || !clientSecret) {
      throw new EnvError(`Configure ${prefix}_CLIENT_ID and ${prefix}_CLIENT_SECRET together.`);
    }
    providers[provider] = { clientId, clientSecret };
  }
  return providers;
}
