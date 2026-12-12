export interface ApiEnv {
  host: string;
  port: number;
  allowedOrigins: string[];
  cookieSecure: boolean;
  apiVersion: string;
  databaseUrl: string | null;
  databaseMaxConnections: number;
  autoMigrate: boolean;
  allowDevTokenPreview: boolean;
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
  "https://next.kipivo.com",
] as const;

export const DEFAULT_API_VERSION = "0.0.1-canary.0";

export function loadApiEnv(raw: Record<string, string | undefined> = process.env): ApiEnv {
  const host = raw.HOST?.trim() || "127.0.0.1";
  const parsedPort = Number.parseInt(raw.PORT ?? "3001", 10);
  const port = Number.isFinite(parsedPort) && parsedPort > 0 ? parsedPort : 3001;

  const allowedOrigins = raw.ALLOWED_ORIGINS
    ? raw.ALLOWED_ORIGINS.split(",")
        .map((origin) => origin.trim())
        .filter((origin) => origin.length > 0)
    : [...DEFAULT_ALLOWED_ORIGINS];

  const cookieSecure =
    raw.COOKIE_SECURE !== undefined ? raw.COOKIE_SECURE === "true" : raw.NODE_ENV === "production";

  const databaseUrl = raw.DATABASE_URL?.trim() || null;
  const parsedMax = Number.parseInt(raw.DATABASE_MAX_CONNECTIONS ?? "10", 10);
  const databaseMaxConnections = Number.isFinite(parsedMax) && parsedMax > 0 ? parsedMax : 10;

  const autoMigrate =
    raw.AUTO_MIGRATE !== undefined ? raw.AUTO_MIGRATE === "true" : Boolean(databaseUrl);
  const allowDevTokenPreview =
    raw.ALLOW_DEV_TOKEN_PREVIEW !== undefined
      ? raw.ALLOW_DEV_TOKEN_PREVIEW === "true"
      : !raw.RESEND_API_KEY?.trim();

  return {
    host,
    port,
    allowedOrigins,
    cookieSecure,
    apiVersion: raw.API_VERSION?.trim() || DEFAULT_API_VERSION,
    databaseUrl,
    databaseMaxConnections,
    autoMigrate,
    allowDevTokenPreview,
    appWebOrigin: raw.APP_WEB_ORIGIN?.trim() || "https://next.kipivo.com",
    resendApiKey: raw.RESEND_API_KEY?.trim() || null,
    emailFrom: raw.EMAIL_FROM?.trim() || "Kipivo <auth@kipivo.com>",
    githubClientId: raw.GITHUB_CLIENT_ID?.trim() || null,
    githubClientSecret: raw.GITHUB_CLIENT_SECRET?.trim() || null,
    googleClientId: raw.GOOGLE_CLIENT_ID?.trim() || null,
    googleClientSecret: raw.GOOGLE_CLIENT_SECRET?.trim() || null,
  };
}
