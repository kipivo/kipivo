import { randomBytes } from "node:crypto";
import { trustedProxyIps } from "@kipivo/auth/proxy";
import { databaseEnv } from "@kipivo/db";
import { defineEnv, definePreset, z } from "@voidmix/env";

const origin = z
  .string()
  .refine((value) => {
    const url = URL.parse(value);
    if (!url || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
      return false;
    }
    return (
      url.protocol === "https:" ||
      (url.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname))
    );
  })
  .transform((value) => new URL(value).origin);

const authEnv = definePreset({
  server: {
    API_TRUSTED_PROXY_IPS: trustedProxyIps.prefault("127.0.0.1,::1"),
    BETTER_AUTH_URL: origin,
    BETTER_AUTH_SECRET: z.string().refine((value) => value.trim().length >= 32),
  },
});

export function loadApiEnv(runtimeEnv: NodeJS.ProcessEnv) {
  return defineEnv({ extends: [databaseEnv, authEnv], runtimeEnv });
}

export function loadDevAuth(runtimeEnv: NodeJS.ProcessEnv) {
  return defineEnv({
    ...authEnv,
    runtimeEnv: {
      API_TRUSTED_PROXY_IPS: runtimeEnv.API_TRUSTED_PROXY_IPS,
      BETTER_AUTH_URL: runtimeEnv.BETTER_AUTH_URL ?? "http://127.0.0.1:3100",
      BETTER_AUTH_SECRET: runtimeEnv.BETTER_AUTH_SECRET ?? randomBytes(32).toString("base64url"),
    },
  });
}
