import { defineEnv, definePreset, z } from "@voidmix/env";
import { databaseEnv, decodeCredentialEncryptionKey } from "./database.js";
import { trustedProxyIps } from "./proxy.js";
import { ServiceSettingError, listenerPort, isLoopbackHost, serviceAddress } from "./services.js";

function trimOptional(value: unknown) {
  return typeof value === "string" ? value.trim() || undefined : value;
}

const optionalText = z.preprocess(trimOptional, z.string().optional());
const optionalRelaySecret = z.preprocess(trimOptional, z.string().min(32).optional());
const optionalWebhookUrl = z.preprocess(
  trimOptional,
  z
    .string()
    .refine((value) => {
      const url = URL.parse(value);
      if (!url || url.username || url.password || url.hash) return false;
      return (
        url.protocol === "https:" || (url.protocol === "http:" && isLoopbackHost(url.hostname))
      );
    })
    .optional(),
);
const optionalFromAddress = z.preprocess(
  trimOptional,
  z
    .string()
    .refine((value) => {
      if (/[\r\n]/.test(value)) return false;
      const bracketed = value.match(/^[^<>]+<([^<>]+)>$/);
      const address = bracketed ? bracketed[1]!.trim() : value;
      return z.email().safeParse(address).success;
    })
    .optional(),
);

// Shared by the local listeners and the Web proxy. API requires an explicit origin.
const optionalPort = z
  .string()
  .regex(/^[1-9]\d{0,4}$/)
  .refine((value) => Number(value) <= 65535)
  .optional();
const addresses = definePreset({
  id: "web-api-addresses",
  server: {
    APP_URL: z.string().optional(),
    BETTER_AUTH_URL: z.string().optional(),
    WEB_PORT: optionalPort,
    API_URL: z.string().optional(),
    API_UPSTREAM_URL: z.string().optional(),
    API_PORT: optionalPort,
  },
});

const web = definePreset({
  id: "web",
  extends: [addresses],
  server: { WEB_TRUSTED_PROXY_IPS: trustedProxyIps.prefault("none") },
});

const relay = definePreset({
  id: "relay",
  server: {
    RELAY_URL: z.string().optional(),
    RELAY_PORT: optionalPort,
    RELAY_TICKET_SECRET: optionalRelaySecret,
  },
});

const authEnv = definePreset({
  id: "auth",
  server: {
    API_TRUSTED_PROXY_IPS: trustedProxyIps.prefault("127.0.0.1,::1"),
    APP_URL: z.string().min(1),
    BETTER_AUTH_SECRET: z.string().refine((value) => value.trim().length >= 32),
    GITHUB_CLIENT_ID: optionalText,
    GITHUB_CLIENT_SECRET: optionalText,
    GOOGLE_CLIENT_ID: optionalText,
    GOOGLE_CLIENT_SECRET: optionalText,
  },
});

const email = definePreset({
  id: "email",
  server: {
    RESEND_API_KEY: optionalText,
    AUTH_EMAIL_FROM: optionalFromAddress,
    AUTH_EMAIL_WEBHOOK_URL: optionalWebhookUrl,
    AUTH_EMAIL_WEBHOOK_SECRET: optionalText,
  },
});

const credentialsEnv = definePreset({
  id: "credentials",
  server: {
    WEB_SEARCH_ENABLED: z
      .enum(["true", "false"])
      .default("true")
      .transform((value) => value === "true"),
    KIPIVO_CREDENTIALS_KEY: z.string().optional(),
    CREDENTIALS_KEY: z.string().refine((value) => {
      try {
        decodeCredentialEncryptionKey(value);
        return true;
      } catch {
        return false;
      }
    }),
  },
});

// The embedded development database is the only mode without a DATABASE_URL.
const apiBase = definePreset({
  id: "api-base",
  extends: [addresses, relay, authEnv, email, credentialsEnv],
});
const api = definePreset({ id: "api", extends: [apiBase, databaseEnv] });
const docs = definePreset({ id: "docs", server: { DOCS_PORT: optionalPort } });

// PORT, HOST and Nitro overrides are process-only and never read from checkout files.
export const servicePresets = { api, web, relay, docs };
export type ServiceName = keyof typeof servicePresets;

export function serviceKeys(name: ServiceName) {
  return Object.keys(servicePresets[name].server);
}

export function applyServiceEnv(
  name: ServiceName,
  target: NodeJS.ProcessEnv,
  saved: NodeJS.ProcessEnv,
) {
  for (const key of serviceKeys(name)) {
    if (saved[key] !== undefined) target[key] ??= saved[key];
  }
}

export function readWebSettings(raw: NodeJS.ProcessEnv) {
  const env = defineEnv({ extends: [web], runtimeEnv: raw });
  return { upstream: serviceAddress("api", raw).origin, peers: env.WEB_TRUSTED_PROXY_IPS };
}

export function readRelaySecret(raw: NodeJS.ProcessEnv) {
  const env = defineEnv({ extends: [relay], runtimeEnv: raw });
  return env.RELAY_TICKET_SECRET;
}

export function docsListener(env: NodeJS.ProcessEnv) {
  const { DOCS_PORT } = defineEnv({ extends: [docs], runtimeEnv: env });
  return {
    host: env.NITRO_HOST ?? env.HOST ?? "127.0.0.1",
    port: listenerPort("docs", env, Number(DOCS_PORT ?? "3200")),
  };
}

export function apiDevDefaults(env: NodeJS.ProcessEnv) {
  env.APP_URL ??= serviceAddress("web", env).origin;
  if (env.RELAY_PORT && env.RELAY_TICKET_SECRET) {
    env.RELAY_URL ??= serviceAddress("relay", env).origin;
  }
}

// Existing databases need the original key until their deployment settings are renamed.
function credentialKey(env: NodeJS.ProcessEnv) {
  const key = env.CREDENTIALS_KEY;
  const legacy = env.KIPIVO_CREDENTIALS_KEY;
  if (key && legacy && key !== legacy) {
    throw new ServiceSettingError(
      "CREDENTIALS_KEY conflicts with KIPIVO_CREDENTIALS_KEY. Keep the original value when renaming the key.",
      ["CREDENTIALS_KEY", "KIPIVO_CREDENTIALS_KEY"],
      "conflict",
    );
  }
  return key ?? legacy;
}

function normalizeApiEnv(runtimeEnv: NodeJS.ProcessEnv, temporarySecret?: () => string) {
  const credentials = credentialKey(runtimeEnv);
  return {
    ...runtimeEnv,
    APP_URL:
      temporarySecret || runtimeEnv.APP_URL !== undefined || runtimeEnv.BETTER_AUTH_URL
        ? serviceAddress("web", runtimeEnv).origin
        : undefined,
    BETTER_AUTH_SECRET: runtimeEnv.BETTER_AUTH_SECRET ?? temporarySecret?.(),
    CREDENTIALS_KEY: credentials ?? temporarySecret?.(),
  };
}

export function readApiSettings(raw: NodeJS.ProcessEnv, temporarySecret: () => string) {
  const env = defineEnv({ extends: [apiBase], runtimeEnv: normalizeApiEnv(raw, temporarySecret) });
  validateIntegrations(env);
  return env;
}

export function loadApiEnv(raw: NodeJS.ProcessEnv) {
  const env = defineEnv({ extends: [api], runtimeEnv: normalizeApiEnv(raw) });
  validateIntegrations(env);
  return env;
}

function validateIntegrations(env: ReturnType<typeof readApiSettings>) {
  function requirePair(left: keyof typeof env, right: keyof typeof env) {
    if (Boolean(env[left]) !== Boolean(env[right])) {
      throw new ServiceSettingError(
        `${left} and ${right} must both be set.`,
        [left, right],
        "incomplete",
      );
    }
  }
  requirePair("GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET");
  requirePair("GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET");
  const hasResend = Boolean(env.RESEND_API_KEY || env.AUTH_EMAIL_FROM);
  const hasWebhook = Boolean(env.AUTH_EMAIL_WEBHOOK_URL || env.AUTH_EMAIL_WEBHOOK_SECRET);
  if (hasResend && hasWebhook) {
    throw new ServiceSettingError(
      "Configure either RESEND_API_KEY/AUTH_EMAIL_FROM or AUTH_EMAIL_WEBHOOK_URL, not both.",
      ["RESEND_API_KEY", "AUTH_EMAIL_FROM", "AUTH_EMAIL_WEBHOOK_URL", "AUTH_EMAIL_WEBHOOK_SECRET"],
      "conflict",
    );
  }
  requirePair("RESEND_API_KEY", "AUTH_EMAIL_FROM");
  if (env.AUTH_EMAIL_WEBHOOK_SECRET && !env.AUTH_EMAIL_WEBHOOK_URL) {
    throw new ServiceSettingError(
      "AUTH_EMAIL_WEBHOOK_SECRET requires AUTH_EMAIL_WEBHOOK_URL.",
      ["AUTH_EMAIL_WEBHOOK_SECRET", "AUTH_EMAIL_WEBHOOK_URL"],
      "incomplete",
    );
  }
  requirePair("RELAY_URL", "RELAY_TICKET_SECRET");
  if (env.RELAY_URL) serviceAddress("relay", { RELAY_URL: env.RELAY_URL });
}
