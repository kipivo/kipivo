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

export function loadApiEnv(raw: Record<string, string | undefined> = process.env): ApiEnv {
  const nodeEnv = raw.NODE_ENV?.trim() || "development";
  const isProduction = nodeEnv === "production";
  const host = raw.HOST?.trim() || "127.0.0.1";
  const parsedPort = Number.parseInt(raw.PORT ?? "3001", 10);
  const port = Number.isFinite(parsedPort) && parsedPort > 0 ? parsedPort : 3001;

  const allowedOrigins = raw.ALLOWED_ORIGINS
    ? raw.ALLOWED_ORIGINS.split(",")
        .map((origin) => origin.trim())
        .filter((origin) => origin.length > 0)
    : [...DEFAULT_ALLOWED_ORIGINS];

  const cookieSecure =
    raw.COOKIE_SECURE !== undefined ? raw.COOKIE_SECURE === "true" : isProduction;

  const databaseUrl = raw.DATABASE_URL?.trim() || null;
  const parsedMax = Number.parseInt(raw.DATABASE_MAX_CONNECTIONS ?? "10", 10);
  const databaseMaxConnections = Number.isFinite(parsedMax) && parsedMax > 0 ? parsedMax : 10;

  const autoMigrate =
    raw.AUTO_MIGRATE !== undefined ? raw.AUTO_MIGRATE === "true" : Boolean(databaseUrl);

  const requestedDevPreview = raw.ALLOW_DEV_TOKEN_PREVIEW?.trim().toLowerCase() === "true";
  if (isProduction && requestedDevPreview) {
    throw new Error(
      "Invalid configuration: ALLOW_DEV_TOKEN_PREVIEW=true is forbidden when NODE_ENV=production",
    );
  }
  const allowDevTokenPreview = !isProduction && requestedDevPreview;

  const resendApiKey = raw.RESEND_API_KEY?.trim() || null;
  const githubClientId = raw.GITHUB_CLIENT_ID?.trim() || null;
  const githubClientSecret = raw.GITHUB_CLIENT_SECRET?.trim() || null;
  const googleClientId = raw.GOOGLE_CLIENT_ID?.trim() || null;
  const googleClientSecret = raw.GOOGLE_CLIENT_SECRET?.trim() || null;

  const emailConfigured = Boolean(resendApiKey);
  const githubOAuthConfigured = Boolean(githubClientId && githubClientSecret);
  const googleOAuthConfigured = Boolean(googleClientId && googleClientSecret);

  const rawAuthSecret = raw.AUTH_SECRET?.trim() || raw.BETTER_AUTH_SECRET?.trim() || "";
  const authSecret =
    rawAuthSecret ||
    (isProduction
      ? "kipivo-missing-auth-secret-set-AUTH_SECRET-immediately"
      : "kipivo-local-dev-better-auth-secret-32chars");
  const authBaseUrl =
    raw.AUTH_BASE_URL?.trim() ||
    raw.BETTER_AUTH_URL?.trim() ||
    (isProduction ? "https://api.kipivo.com" : `http://${host}:${port}`);

  const startupWarnings: string[] = [];
  if (isProduction && rawAuthSecret.length < 32) {
    startupWarnings.push(
      "AUTH_SECRET (or BETTER_AUTH_SECRET) is missing or shorter than 32 chars in production",
    );
  }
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
    allowedOrigins,
    cookieSecure,
    apiVersion: raw.API_VERSION?.trim() || DEFAULT_API_VERSION,
    databaseUrl,
    databaseMaxConnections,
    autoMigrate,
    allowDevTokenPreview,
    emailConfigured,
    githubOAuthConfigured,
    googleOAuthConfigured,
    startupWarnings,
    authSecret,
    authBaseUrl,
    appWebOrigin: raw.APP_WEB_ORIGIN?.trim() || "https://kipivo.com",
    resendApiKey,
    emailFrom: raw.EMAIL_FROM?.trim() || "Kipivo <auth@kipivo.com>",
    githubClientId,
    githubClientSecret,
    googleClientId,
    googleClientSecret,
  };
}
