import { defineEnv, env, z } from "@voidmix/env";

export interface ApiEnv {
  nodeEnv: string;
  isProduction: boolean;
  host: string;
  port: number;
  allowedOrigins: string[];
  cookieSecure: boolean;
  apiVersion: string;
  databaseUrl: string | null;
  databaseMaxConnections: number;
  autoMigrate: boolean;
  resetCanarySchema: boolean;
  allowDevTokenPreview: boolean;
  emailConfigured: boolean;
  githubOAuthConfigured: boolean;
  googleOAuthConfigured: boolean;
  startupWarnings: string[];
  authSecret: string;
  authBaseUrl: string;
  appWebOrigin: string;
  resendApiKey: string | null;
  emailFrom: string;
  githubClientId: string | null;
  githubClientSecret: string | null;
  googleClientId: string | null;
  googleClientSecret: string | null;
}

export const DEFAULT_ALLOWED_ORIGINS = [
  "http://localhost:3000",
  "http://127.0.0.1:3000",
  "http://localhost:1420",
  "http://127.0.0.1:1420",
  "tauri://localhost",
  "http://tauri.localhost",
  "https://kipivo.dev",
  "https://kipivo.com",
  "https://canary.kipivo.com",
  "https://next.kipivo.com",
] as const;

export const DEFAULT_API_VERSION = "0.0.1-canary.0";

const text = z.string().trim();
const httpUrl = env.url({ protocol: /^https?$/ }).refine((value) => {
  const url = URL.parse(value);
  return (
    url !== null &&
    /^https?:\/\//i.test(value) &&
    !url.username &&
    !url.password &&
    !/[?#]/.test(value)
  );
});
const origin = httpUrl
  .refine((value) => URL.parse(value)?.pathname === "/")
  .transform((value) => new URL(value).origin);
// Never interpret stringbool aliases such as "yes" or "1" as a migration opt-in.
const migrationFlag = z.enum(["true", "false"]).transform((value) => value === "true");

const apiSchema = {
  NODE_ENV: text.toLowerCase().default("development"),
  HOST: text.default("127.0.0.1"),
  PORT: env.port(3001),
  API_VERSION: text.default(DEFAULT_API_VERSION),
  ALLOWED_ORIGINS: env
    .list()
    .pipe(z.array(z.union([origin, z.literal("tauri://localhost")])).min(1))
    .default([...DEFAULT_ALLOWED_ORIGINS]),
  COOKIE_SECURE: env.boolean().optional(),
  DATABASE_URL: env
    .url()
    .refine((value) => /^postgres(ql)?:\/\/\/?[^/?#]/i.test(value))
    .optional(),
  DATABASE_MAX_CONNECTIONS: text
    .regex(/^\d+$/)
    .transform(Number)
    .pipe(z.int().positive())
    .default(10),
  AUTO_MIGRATE: migrationFlag.optional(),
  RESET_CANARY_SCHEMA: migrationFlag.default(false),
  ALLOW_DEV_TOKEN_PREVIEW: text
    .toLowerCase()
    .pipe(z.enum(["true", "false"]))
    .default("false"),
  AUTH_SECRET: text.optional(),
  BETTER_AUTH_SECRET: text.optional(),
  AUTH_BASE_URL: httpUrl.optional(),
  BETTER_AUTH_URL: httpUrl.optional(),
  APP_WEB_ORIGIN: origin.default("https://kipivo.com"),
  RESEND_API_KEY: text.optional(),
  EMAIL_FROM: text.default("Kipivo <auth@kipivo.com>"),
  GITHUB_CLIENT_ID: text.optional(),
  GITHUB_CLIENT_SECRET: text.optional(),
  GOOGLE_CLIENT_ID: text.optional(),
  GOOGLE_CLIENT_SECRET: text.optional(),
};

export function loadApiEnv(raw: Record<string, string | undefined> = process.env): ApiEnv {
  const config = defineEnv({ server: apiSchema, runtimeEnv: raw });
  const nodeEnv = config.NODE_ENV;
  const isProduction = nodeEnv === "production";
  const host = config.HOST;
  const port = config.PORT;
  const cookieSecure = config.COOKIE_SECURE ?? isProduction;
  const databaseUrl = config.DATABASE_URL ?? null;
  const allowDevTokenPreview = config.ALLOW_DEV_TOKEN_PREVIEW === "true";
  if (isProduction && allowDevTokenPreview) {
    throw new Error(
      "Invalid configuration: ALLOW_DEV_TOKEN_PREVIEW=true is forbidden when NODE_ENV=production",
    );
  }

  const resendApiKey = config.RESEND_API_KEY ?? null;
  const githubClientId = config.GITHUB_CLIENT_ID ?? null;
  const githubClientSecret = config.GITHUB_CLIENT_SECRET ?? null;
  const googleClientId = config.GOOGLE_CLIENT_ID ?? null;
  const googleClientSecret = config.GOOGLE_CLIENT_SECRET ?? null;
  const emailConfigured = Boolean(resendApiKey);
  const githubOAuthConfigured = Boolean(githubClientId && githubClientSecret);
  const googleOAuthConfigured = Boolean(googleClientId && googleClientSecret);

  const rawAuthSecret = config.AUTH_SECRET ?? config.BETTER_AUTH_SECRET ?? "";
  if (isProduction && rawAuthSecret.length < 32)
    throw new Error(
      "AUTH_SECRET or BETTER_AUTH_SECRET must contain at least 32 characters in production",
    );
  const authSecret = rawAuthSecret || "kipivo-local-dev-better-auth-secret-32chars";
  const authBaseUrl =
    config.AUTH_BASE_URL ??
    config.BETTER_AUTH_URL ??
    (isProduction ? "https://api.kipivo.com" : `http://${host}:${port}`);

  const startupWarnings: string[] = [];
  if (!emailConfigured && !allowDevTokenPreview) {
    startupWarnings.push(
      "RESEND_API_KEY is not configured: magic-link and password-reset endpoints will return 503 EMAIL_DELIVERY_UNAVAILABLE",
    );
  }
  if (!githubOAuthConfigured && !allowDevTokenPreview) {
    startupWarnings.push(
      "GITHUB_CLIENT_ID/GITHUB_CLIENT_SECRET not configured: GitHub OAuth sign-in is disabled",
    );
  }
  if (!googleOAuthConfigured && !allowDevTokenPreview) {
    startupWarnings.push(
      "GOOGLE_CLIENT_ID/GOOGLE_CLIENT_SECRET not configured: Google OAuth sign-in is disabled",
    );
  }
  if (isProduction && !cookieSecure) {
    startupWarnings.push(
      "COOKIE_SECURE is false in production; HTTPS session cookies are recommended",
    );
  }

  return {
    nodeEnv,
    isProduction,
    host,
    port,
    allowedOrigins: config.ALLOWED_ORIGINS,
    cookieSecure,
    apiVersion: config.API_VERSION,
    databaseUrl,
    databaseMaxConnections: config.DATABASE_MAX_CONNECTIONS,
    // @voidmix/env treats blanks as missing. An explicitly blank flag must keep migrations off.
    autoMigrate: config.AUTO_MIGRATE ?? (raw.AUTO_MIGRATE === undefined && Boolean(databaseUrl)),
    resetCanarySchema: config.RESET_CANARY_SCHEMA,
    allowDevTokenPreview,
    emailConfigured,
    githubOAuthConfigured,
    googleOAuthConfigured,
    startupWarnings,
    authSecret,
    authBaseUrl,
    appWebOrigin: config.APP_WEB_ORIGIN,
    resendApiKey,
    emailFrom: config.EMAIL_FROM,
    githubClientId,
    githubClientSecret,
    googleClientId,
    googleClientSecret,
  };
}
