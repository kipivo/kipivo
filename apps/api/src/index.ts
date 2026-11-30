import { createFlyProvider } from "./sandbox/fly";
import { billingCatalog } from "./billing/stripe";
import { log } from "./observability";
import { BotRuntimeError } from "./agent";
import { maxFileBytes } from "@kipivo/protocol";
import { S3Client } from "bun";
import { homedir } from "node:os";
import { join } from "node:path";
import { createDefaultBotRuntime } from "./agent";
import { resendEmail } from "./auth/email";
import { createControlPlane } from "./app";
import { connectDb, localDatabaseUrl } from "./db";
import { defaultRedisUrl } from "./realtime";
import { createDockerProvider } from "./sandbox/docker";
import { localFsStorage, s3Storage } from "./storage/adapter";
import { createTelegramAdapter } from "./channels/telegram";
import { createSlackAdapter } from "./channels/slack";
import { createDiscordAdapter } from "./channels/discord";
import { createFeishuAdapter } from "./channels/feishu";

const production = process.env.NODE_ENV === "production";
function setting(name: string, localValue: string) {
  const value = process.env[name] || (!production && localValue);
  if (!value) throw new Error(`${name} is required in production`);
  return value;
}
function positiveInt(name: string, fallback: number) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isSafeInteger(value) || value < 1)
    throw new Error(`${name} must be a positive integer`);
  return value;
}
const port = positiveInt("PORT", 3000);
const hostname = process.env.HOST ?? "127.0.0.1";
const baseUrl = setting("BETTER_AUTH_URL", `http://${hostname}:${port}`);
const secret = setting("BETTER_AUTH_SECRET", "kipivo-local-development-secret-only");
if (production && (new URL(baseUrl).protocol !== "https:" || secret.length < 32)) {
  throw new Error(
    "Production requires an HTTPS BETTER_AUTH_URL and a BETTER_AUTH_SECRET of at least 32 characters",
  );
}
const turnstileSecret = process.env.TURNSTILE_SECRET_KEY;
const turnstileSiteKey = process.env.VITE_TURNSTILE_SITE_KEY;
if (!!turnstileSecret !== !!turnstileSiteKey)
  throw new Error("Set both TURNSTILE_SECRET_KEY and VITE_TURNSTILE_SITE_KEY");
const githubId = process.env.GITHUB_CLIENT_ID;
const githubSecret = process.env.GITHUB_CLIENT_SECRET;
if (!!githubId !== !!githubSecret)
  throw new Error("Set both GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET");
const telegramBotToken = process.env.TELEGRAM_BOT_TOKEN;
const telegramWebhookSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
if (!!telegramBotToken !== !!telegramWebhookSecret)
  throw new Error("Set both TELEGRAM_BOT_TOKEN and TELEGRAM_WEBHOOK_SECRET");
const databaseUrl = setting("DATABASE_URL", localDatabaseUrl);
const redisUrl = setting("REDIS_URL", defaultRedisUrl);
const lostGraceMs = positiveInt("RUNNER_LOST_GRACE_MS", 600_000);
const sandboxImage = process.env.SANDBOX_DOCKER_IMAGE;
const sandboxExecutor = process.env.SANDBOX_EXECUTOR ?? "acp";
const sandboxApiUrl = process.env.SANDBOX_CONTROL_PLANE_URL ?? baseUrl;
if (sandboxImage && sandboxExecutor !== "mock" && sandboxExecutor !== "acp")
  throw new Error("SANDBOX_EXECUTOR must be mock or acp");
const bucket = process.env.KIPIVO_STORAGE_BUCKET;
const storage = bucket
  ? s3Storage(new S3Client({ bucket }))
  : localFsStorage(process.env.KIPIVO_STORAGE_DIR ?? join(homedir(), ".kipivo", "storage"));
const storageLimit = Math.min(positiveInt("KIPIVO_FILE_MAX_BYTES", maxFileBytes), maxFileBytes);
const { db, close } = connectDb(databaseUrl);
const stripeApiKey = process.env.KIPIVO_STRIPE_SECRET_KEY;
const stripeWebhookSecret = process.env.KIPIVO_STRIPE_WEBHOOK_SECRET;
const stripeCatalog = process.env.KIPIVO_BILLING_CATALOG;
if (
  [stripeApiKey, stripeWebhookSecret, stripeCatalog].some(Boolean) &&
  ![stripeApiKey, stripeWebhookSecret, stripeCatalog].every(Boolean)
) {
  throw new Error(
    "Set KIPIVO_STRIPE_SECRET_KEY, KIPIVO_STRIPE_WEBHOOK_SECRET and KIPIVO_BILLING_CATALOG together",
  );
}
const billing =
  stripeApiKey && stripeWebhookSecret && stripeCatalog
    ? {
        apiKey: stripeApiKey,
        webhookSecret: stripeWebhookSecret,
        catalog: billingCatalog.parse(JSON.parse(stripeCatalog)),
      }
    : undefined;
const flyApp = process.env.SANDBOX_FLY_APP;
const flyRegion = process.env.SANDBOX_FLY_REGION;
const flyImage = process.env.SANDBOX_FLY_IMAGE;
const flyToken = process.env.SANDBOX_FLY_TOKEN;
const flyConfigured = [flyApp, flyRegion, flyImage, flyToken].some(Boolean);
if (
  flyConfigured &&
  (!billing ||
    sandboxImage ||
    !flyApp ||
    !flyRegion ||
    !flyImage ||
    !flyToken ||
    new URL(sandboxApiUrl).protocol !== "https:")
) {
  throw new Error("Fly Sandbox requires billing, an HTTPS control plane and complete Fly settings");
}
const sandboxProvider =
  flyApp && flyRegion && flyImage && flyToken
    ? createFlyProvider({
        app: flyApp,
        region: flyRegion,
        image: flyImage,
        token: flyToken,
        volumeSizeGb: positiveInt("SANDBOX_FLY_VOLUME_GB", 10),
      })
    : sandboxImage &&
      createDockerProvider({
        image: sandboxImage,
        executor: sandboxExecutor as "mock" | "acp",
      });
const sloProvider = process.env.KIPIVO_SLO_WEBHOOK_PROVIDER ?? "generic";
if (
  sloProvider !== "generic" &&
  sloProvider !== "slack" &&
  sloProvider !== "feishu" &&
  sloProvider !== "telegram"
)
  throw new Error("Invalid SLO webhook provider");
const server = await createControlPlane({
  telemetry: {
    posthog:
      process.env.POSTHOG_API_KEY && process.env.POSTHOG_HOST
        ? { apiKey: process.env.POSTHOG_API_KEY, host: process.env.POSTHOG_HOST }
        : undefined,
    otlp: process.env.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT
      ? { endpoint: process.env.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT }
      : undefined,
    alert: process.env.KIPIVO_SLO_WEBHOOK_URL
      ? {
          url: process.env.KIPIVO_SLO_WEBHOOK_URL,
          provider: sloProvider,
          chatId: process.env.KIPIVO_SLO_TELEGRAM_CHAT_ID,
        }
      : undefined,
  },
  ops: {
    emails: process.env.KIPIVO_OPS_ADMIN_EMAILS?.split(",") ?? [],
    singleCreditCap: positiveInt("KIPIVO_OPS_CREDITS_SINGLE_CAP", 1_000_000_000),
    monthlyCreditCap: positiveInt("KIPIVO_OPS_CREDITS_MONTHLY_CAP", 10_000_000_000),
  },
  billing,
  db,
  redisUrl,
  port,
  hostname,
  lostGraceMs,
  metricsToken: process.env.KIPIVO_METRICS_TOKEN,
  trustProxy: process.env.KIPIVO_TRUST_PROXY === "1",
  storage: { adapter: storage, limit: storageLimit },
  settingsSecret: process.env.KIPIVO_CREDENTIALS_SECRET || secret,
  botRuntime: createDefaultBotRuntime() ?? {
    start() {
      throw new BotRuntimeError("provider_failed");
    },
  },
  voice: {
    apiKey: process.env.KIPIVO_TRANSCRIPTION_API_KEY,
    baseUrl: process.env.KIPIVO_TRANSCRIPTION_URL,
    model: process.env.KIPIVO_TRANSCRIPTION_MODEL,
  },
  push: { accessToken: process.env.EXPO_ACCESS_TOKEN },
  channelAdapters: {
    telegram: createTelegramAdapter({ telegramBotToken, telegramWebhookSecret }),
    slack: createSlackAdapter({
      token: process.env.SLACK_BOT_TOKEN,
      signingSecret: process.env.SLACK_SIGNING_SECRET,
      botUserId: process.env.SLACK_BOT_USER_ID,
    }),
    discord: createDiscordAdapter({
      token: process.env.DISCORD_BOT_TOKEN,
      publicKey: process.env.DISCORD_PUBLIC_KEY,
      applicationId: process.env.DISCORD_APPLICATION_ID,
    }),
    feishu: createFeishuAdapter({
      appId: process.env.FEISHU_APP_ID,
      appSecret: process.env.FEISHU_APP_SECRET,
      encryptKey: process.env.FEISHU_ENCRYPT_KEY,
      verificationToken: process.env.FEISHU_VERIFICATION_TOKEN,
      botOpenId: process.env.FEISHU_BOT_OPEN_ID,
    }),
  },
  sandbox: sandboxProvider
    ? {
        provider: sandboxProvider,
        registrationSecret: secret,
        controlPlaneUrl: sandboxApiUrl,
        idleMs: positiveInt("SANDBOX_IDLE_MS", 600_000),
      }
    : undefined,
  auth: {
    turnstile:
      turnstileSecret && turnstileSiteKey
        ? { secret: turnstileSecret, siteKey: turnstileSiteKey }
        : undefined,
    baseUrl,
    maxSessions: positiveInt("KIPIVO_MAX_SESSIONS", 10),
    email: resendEmail(process.env.RESEND_API_KEY, process.env.KIPIVO_EMAIL_FROM),
    secret,
    github:
      githubId && githubSecret ? { clientId: githubId, clientSecret: githubSecret } : undefined,
    devLogin: process.env.KIPIVO_DEV_LOGIN === "1",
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
