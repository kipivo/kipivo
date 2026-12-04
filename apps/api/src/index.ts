import { createFlyProvider } from "./sandbox/fly";
import { log } from "./observability";
import { BotRuntimeError } from "@kipivo/agent-runtime";
import { maxFileBytes } from "@kipivo/protocol";
import { S3Client } from "bun";
import { homedir } from "node:os";
import { join } from "node:path";
import { createDefaultBotRuntime } from "./agent";
import { resendEmail } from "./auth/email";
import { createControlPlane } from "./app";
import { connectDb } from "@kipivo/db/factory";
import { readApiEnv } from "./env";
import { createDockerProvider } from "./sandbox/docker";
import { localFsStorage, s3Storage } from "./storage/adapter";
import { createTelegramAdapter } from "./channels/telegram";
import { createSlackAdapter } from "./channels/slack";
import { createDiscordAdapter } from "./channels/discord";
import { createFeishuAdapter } from "./channels/feishu";

const { env, runtime, databaseUrl, redisUrl, baseUrl, secret, sandboxVolumeSizeGb, sandboxIdleMs } =
  readApiEnv();
const { PORT: port, HOST: hostname } = env;
const turnstileSecret = env.TURNSTILE_SECRET_KEY;
const turnstileSiteKey = env.VITE_TURNSTILE_SITE_KEY;
const githubId = env.GITHUB_CLIENT_ID;
const githubSecret = env.GITHUB_CLIENT_SECRET;
const telegramBotToken = env.TELEGRAM_BOT_TOKEN;
const telegramWebhookSecret = env.TELEGRAM_WEBHOOK_SECRET;
const sandboxImage = env.SANDBOX_DOCKER_IMAGE;
const sandboxExecutor = env.SANDBOX_EXECUTOR;
const sandboxApiUrl = env.SANDBOX_CONTROL_PLANE_URL ?? baseUrl;
const botRuntime = createDefaultBotRuntime(env) ?? {
  start() {
    throw new BotRuntimeError("provider_failed");
  },
};
const bucket = env.KIPIVO_STORAGE_BUCKET;
const storage = bucket
  ? s3Storage(new S3Client({ bucket }))
  : localFsStorage(env.KIPIVO_STORAGE_DIR ?? join(homedir(), ".kipivo", "storage"));
const storageLimit = Math.min(env.KIPIVO_FILE_MAX_BYTES, maxFileBytes);
const stripeApiKey = env.KIPIVO_STRIPE_SECRET_KEY;
const stripeWebhookSecret = env.KIPIVO_STRIPE_WEBHOOK_SECRET;
const stripeCatalog = env.KIPIVO_BILLING_CATALOG;
const billing =
  stripeApiKey && stripeWebhookSecret && stripeCatalog
    ? { apiKey: stripeApiKey, webhookSecret: stripeWebhookSecret, catalog: stripeCatalog }
    : undefined;
const flyApp = env.SANDBOX_FLY_APP;
const flyRegion = env.SANDBOX_FLY_REGION;
const flyImage = env.SANDBOX_FLY_IMAGE;
const flyToken = env.SANDBOX_FLY_TOKEN;
const sandboxProvider =
  flyApp && flyRegion && flyImage && flyToken
    ? createFlyProvider({
        app: flyApp,
        region: flyRegion,
        image: flyImage,
        token: flyToken,
        volumeSizeGb: sandboxVolumeSizeGb,
      })
    : sandboxImage &&
      createDockerProvider({
        image: sandboxImage,
        executor: sandboxExecutor as "mock" | "acp",
      });
const sloProvider = env.KIPIVO_SLO_WEBHOOK_PROVIDER;
const { db, close } = connectDb(databaseUrl);
const server = await createControlPlane({
  telemetry: {
    posthog:
      env.POSTHOG_API_KEY && env.POSTHOG_HOST
        ? { apiKey: env.POSTHOG_API_KEY, host: env.POSTHOG_HOST }
        : undefined,
    otlp: env.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT
      ? { endpoint: env.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT }
      : undefined,
    alert: env.KIPIVO_SLO_WEBHOOK_URL
      ? {
          url: env.KIPIVO_SLO_WEBHOOK_URL,
          provider: sloProvider,
          chatId: env.KIPIVO_SLO_TELEGRAM_CHAT_ID,
        }
      : undefined,
  },
  ops: {
    emails: env.KIPIVO_OPS_ADMIN_EMAILS?.split(",") ?? [],
    singleCreditCap: env.KIPIVO_OPS_CREDITS_SINGLE_CAP,
    monthlyCreditCap: env.KIPIVO_OPS_CREDITS_MONTHLY_CAP,
  },
  billing,
  db,
  redisUrl,
  port,
  hostname,
  runtime,
  lostGraceMs: env.RUNNER_LOST_GRACE_MS,
  metricsToken: env.KIPIVO_METRICS_TOKEN,
  trustProxy: env.KIPIVO_TRUST_PROXY,
  storage: { adapter: storage, limit: storageLimit },
  settingsSecret: env.KIPIVO_CREDENTIALS_SECRET || secret,
  botRuntime,
  voice: {
    apiKey: env.KIPIVO_TRANSCRIPTION_API_KEY,
    baseUrl: env.KIPIVO_TRANSCRIPTION_URL,
    model: env.KIPIVO_TRANSCRIPTION_MODEL,
  },
  push: { accessToken: env.EXPO_ACCESS_TOKEN },
  channelAdapters: {
    telegram: createTelegramAdapter({ telegramBotToken, telegramWebhookSecret }),
    slack: createSlackAdapter({
      token: env.SLACK_BOT_TOKEN,
      signingSecret: env.SLACK_SIGNING_SECRET,
      botUserId: env.SLACK_BOT_USER_ID,
    }),
    discord: createDiscordAdapter({
      token: env.DISCORD_BOT_TOKEN,
      publicKey: env.DISCORD_PUBLIC_KEY,
      applicationId: env.DISCORD_APPLICATION_ID,
    }),
    feishu: createFeishuAdapter({
      appId: env.FEISHU_APP_ID,
      appSecret: env.FEISHU_APP_SECRET,
      encryptKey: env.FEISHU_ENCRYPT_KEY,
      verificationToken: env.FEISHU_VERIFICATION_TOKEN,
      botOpenId: env.FEISHU_BOT_OPEN_ID,
    }),
  },
  sandbox: sandboxProvider
    ? {
        provider: sandboxProvider,
        registrationSecret: secret,
        controlPlaneUrl: sandboxApiUrl,
        idleMs: sandboxIdleMs,
      }
    : undefined,
  auth: {
    turnstile:
      turnstileSecret && turnstileSiteKey
        ? { secret: turnstileSecret, siteKey: turnstileSiteKey }
        : undefined,
    baseUrl,
    maxSessions: env.KIPIVO_MAX_SESSIONS,
    email: resendEmail(env.RESEND_API_KEY, env.KIPIVO_EMAIL_FROM),
    secret,
    github:
      githubId && githubSecret ? { clientId: githubId, clientSecret: githubSecret } : undefined,
    devLogin: env.KIPIVO_DEV_LOGIN,
  },
});
log("info", "api_listening", { port });
let pendingShutdown: Promise<void> | undefined;
const shutdown = () => {
  pendingShutdown ??= server
    .close()
    .finally(close)
    .catch(() => {
      log("error", "shutdown_failed");
      process.exitCode = 1;
    });
};
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
