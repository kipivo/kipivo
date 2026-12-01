import { readDatabaseEnv } from "@kipivo/db/env";
import { defineEnv, type RuntimeEnv } from "@kipivo/env";
import { maxFileBytes } from "@kipivo/protocol";
import { z } from "zod";
import { billingCatalog } from "./billing/stripe";
import { defaultRedisUrl } from "./realtime";

const runtimeSchema = z.object({
  NODE_ENV: z.string().optional(),
  KIPIVO_ALLOW_SIGNUP: z.string().optional(),
  KIPIVO_ALLOWED_EMAILS: z.string().optional(),
});

export function readApiRuntimeEnv(runtimeEnv: RuntimeEnv = process.env) {
  const env = defineEnv({ schema: runtimeSchema, runtimeEnv });
  return {
    production: env.NODE_ENV === "production",
    testing: env.NODE_ENV === "test",
    allowSignup: !["0", "false"].includes(env.KIPIVO_ALLOW_SIGNUP?.trim().toLowerCase() ?? ""),
    allowedEmails: (env.KIPIVO_ALLOWED_EMAILS ?? "")
      .split(",")
      .map((email) => email.trim().toLowerCase())
      .filter(Boolean),
  };
}

export type ApiRuntimeConfig = ReturnType<typeof readApiRuntimeEnv>;

const optional = z.string().optional();
const positiveInt = z.coerce.number().int().positive();
const enabled = optional.transform((value) => value === "1");

const billingSchema = z.string().transform((raw, ctx) => {
  try {
    const result = billingCatalog.safeParse(JSON.parse(raw));
    if (result.success) return result.data;
  } catch {
    // JSON syntax errors can include fragments of the configured value.
  }
  ctx.addIssue({ code: "custom", message: "Invalid billing catalog" });
  return z.NEVER;
});

const fields = z.object({
  NODE_ENV: optional,
  PORT: positiveInt.default(3000),
  HOST: z.string().default("127.0.0.1"),
  BETTER_AUTH_URL: optional,
  BETTER_AUTH_SECRET: optional,
  REDIS_URL: optional,
  TURNSTILE_SECRET_KEY: optional,
  VITE_TURNSTILE_SITE_KEY: optional,
  GITHUB_CLIENT_ID: optional,
  GITHUB_CLIENT_SECRET: optional,
  TELEGRAM_BOT_TOKEN: optional,
  TELEGRAM_WEBHOOK_SECRET: optional,
  RUNNER_LOST_GRACE_MS: positiveInt.default(600_000),
  SANDBOX_DOCKER_IMAGE: optional,
  SANDBOX_EXECUTOR: z.string().default("acp"),
  SANDBOX_CONTROL_PLANE_URL: optional,
  SANDBOX_FLY_APP: optional,
  SANDBOX_FLY_REGION: optional,
  SANDBOX_FLY_IMAGE: optional,
  SANDBOX_FLY_TOKEN: optional,
  SANDBOX_FLY_VOLUME_GB: optional,
  SANDBOX_IDLE_MS: optional,
  KIPIVO_STORAGE_BUCKET: optional,
  KIPIVO_STORAGE_DIR: optional,
  KIPIVO_FILE_MAX_BYTES: positiveInt.default(maxFileBytes),
  KIPIVO_STRIPE_SECRET_KEY: optional,
  KIPIVO_STRIPE_WEBHOOK_SECRET: optional,
  KIPIVO_BILLING_CATALOG: z.preprocess(
    (value) => (value === "" ? undefined : value),
    billingSchema.optional(),
  ),
  KIPIVO_SLO_WEBHOOK_PROVIDER: z
    .enum(["generic", "slack", "feishu", "telegram"])
    .default("generic"),
  KIPIVO_SLO_WEBHOOK_URL: optional,
  KIPIVO_SLO_TELEGRAM_CHAT_ID: optional,
  KIPIVO_OPS_ADMIN_EMAILS: optional,
  KIPIVO_OPS_CREDITS_SINGLE_CAP: positiveInt.default(1_000_000_000),
  KIPIVO_OPS_CREDITS_MONTHLY_CAP: positiveInt.default(10_000_000_000),
  KIPIVO_METRICS_TOKEN: optional,
  KIPIVO_TRUST_PROXY: enabled,
  KIPIVO_CREDENTIALS_SECRET: optional,
  KIPIVO_TRANSCRIPTION_API_KEY: optional,
  KIPIVO_TRANSCRIPTION_URL: optional,
  KIPIVO_TRANSCRIPTION_MODEL: optional,
  KIPIVO_MAX_SESSIONS: positiveInt.default(10),
  KIPIVO_DEV_LOGIN: enabled,
  KIPIVO_BOT_API_KEY: optional,
  KIPIVO_BOT_MODEL: optional,
  KIPIVO_BOT_BASE_URL: optional,
  KIPIVO_BOT_INPUT_CENTS_PER_MILLION: optional,
  KIPIVO_BOT_OUTPUT_CENTS_PER_MILLION: optional,
  POSTHOG_API_KEY: optional,
  POSTHOG_HOST: optional,
  OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: optional,
  EXPO_ACCESS_TOKEN: optional,
  SLACK_BOT_TOKEN: optional,
  SLACK_SIGNING_SECRET: optional,
  SLACK_BOT_USER_ID: optional,
  DISCORD_BOT_TOKEN: optional,
  DISCORD_PUBLIC_KEY: optional,
  DISCORD_APPLICATION_ID: optional,
  FEISHU_APP_ID: optional,
  FEISHU_APP_SECRET: optional,
  FEISHU_ENCRYPT_KEY: optional,
  FEISHU_VERIFICATION_TOKEN: optional,
  FEISHU_BOT_OPEN_ID: optional,
  RESEND_API_KEY: optional,
  KIPIVO_EMAIL_FROM: optional,
});

const schema = fields.superRefine((env, ctx) => {
  function invalid(...keys: (keyof typeof env)[]) {
    for (const key of keys) ctx.addIssue({ code: "custom", path: [key], message: "Invalid value" });
  }
  function together(...keys: (keyof typeof env)[]) {
    if (keys.some((key) => env[key]) && !keys.every((key) => env[key])) invalid(...keys);
  }

  const production = env.NODE_ENV === "production";
  const baseUrl = env.BETTER_AUTH_URL || `http://${env.HOST}:${env.PORT}`;
  const base = URL.parse(baseUrl);
  if (
    !base ||
    base.username ||
    base.password ||
    (production && (!env.BETTER_AUTH_URL || base.protocol !== "https:"))
  )
    invalid("BETTER_AUTH_URL");
  if (production && (env.BETTER_AUTH_SECRET?.length ?? 0) < 32) invalid("BETTER_AUTH_SECRET");
  if (env.REDIS_URL) {
    const redis = URL.parse(env.REDIS_URL);
    if (!redis) invalid("REDIS_URL");
  } else if (production) invalid("REDIS_URL");

  together("TURNSTILE_SECRET_KEY", "VITE_TURNSTILE_SITE_KEY");
  together("GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET");
  together("TELEGRAM_BOT_TOKEN", "TELEGRAM_WEBHOOK_SECRET");
  together("KIPIVO_STRIPE_SECRET_KEY", "KIPIVO_STRIPE_WEBHOOK_SECRET", "KIPIVO_BILLING_CATALOG");
  const fly = [
    "SANDBOX_FLY_APP",
    "SANDBOX_FLY_REGION",
    "SANDBOX_FLY_IMAGE",
    "SANDBOX_FLY_TOKEN",
  ] as const;
  together(...fly);
  const flyEnabled = fly.some((key) => env[key]);
  if (flyEnabled) {
    if (!env.KIPIVO_BILLING_CATALOG) invalid("KIPIVO_BILLING_CATALOG");
    if (env.SANDBOX_DOCKER_IMAGE) invalid("SANDBOX_DOCKER_IMAGE");
    if (URL.parse(env.SANDBOX_CONTROL_PLANE_URL ?? baseUrl)?.protocol !== "https:")
      invalid("SANDBOX_CONTROL_PLANE_URL");
    if (!positiveInt.safeParse(env.SANDBOX_FLY_VOLUME_GB ?? 10).success)
      invalid("SANDBOX_FLY_VOLUME_GB");
  }
  if (env.SANDBOX_DOCKER_IMAGE && !["mock", "acp"].includes(env.SANDBOX_EXECUTOR))
    invalid("SANDBOX_EXECUTOR");
  if (flyEnabled || env.SANDBOX_DOCKER_IMAGE) {
    if (!positiveInt.safeParse(env.SANDBOX_IDLE_MS ?? 600_000).success) invalid("SANDBOX_IDLE_MS");
  }
});

export function readApiEnv(runtimeEnv: RuntimeEnv = process.env) {
  const runtime = readApiRuntimeEnv(runtimeEnv);
  const { databaseUrl } = readDatabaseEnv(runtimeEnv);
  const env = defineEnv({ schema, runtimeEnv });
  const baseUrl = env.BETTER_AUTH_URL || `http://${env.HOST}:${env.PORT}`;
  const secret = env.BETTER_AUTH_SECRET || "kipivo-local-development-secret-only";
  return {
    env,
    runtime,
    databaseUrl,
    redisUrl: env.REDIS_URL || defaultRedisUrl,
    baseUrl,
    secret,
    sandboxVolumeSizeGb: Number(env.SANDBOX_FLY_VOLUME_GB ?? 10),
    sandboxIdleMs: Number(env.SANDBOX_IDLE_MS ?? 600_000),
  };
}
