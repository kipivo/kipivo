import fs from "node:fs";
import path from "node:path";
import { CLOUD_MIGRATIONS_DIR, createPostgresDb, migratePostgresDb } from "@kipivo/db";
import { createCloudApiApp } from "./app.js";
import { loadApiEnv } from "./env.js";
import { DevOutboxEmailDelivery, ResendEmailDelivery } from "./lib/email.js";
import { PgCloudApiStore, PgNativeAuthCodeStore } from "./store/index.js";

const env = loadApiEnv();
for (const warning of env.startupWarnings) {
  console.warn(`[kipivo-api] ${warning}`);
}

const pgHandle = env.databaseUrl
  ? createPostgresDb(env.databaseUrl, {
      maxConnections: env.databaseMaxConnections,
    })
  : null;

function resolveMigrationsFolder(): string {
  const cwdCandidate = path.resolve(process.cwd(), "packages/db/drizzle");
  if (fs.existsSync(cwdCandidate)) return cwdCandidate;
  return CLOUD_MIGRATIONS_DIR;
}

const readyPromise =
  pgHandle && env.autoMigrate
    ? migratePostgresDb(pgHandle, resolveMigrationsFolder()).catch((err) => {
        console.error("[kipivo-api] Auto-migration failed:", err);
        throw err;
      })
    : undefined;

const emailDelivery = env.resendApiKey
  ? new ResendEmailDelivery({ apiKey: env.resendApiKey, from: env.emailFrom })
  : env.allowDevTokenPreview
    ? new DevOutboxEmailDelivery()
    : null;

const app = createCloudApiApp({
  ...(pgHandle
    ? {
        store: new PgCloudApiStore(pgHandle.db),
        authCodes: new PgNativeAuthCodeStore(pgHandle.db),
      }
    : {}),
  ...(readyPromise ? { readyPromise } : {}),
  emailDelivery,
  oauthConfigs: {
    ...(env.githubClientId && env.githubClientSecret
      ? { github: { clientId: env.githubClientId, clientSecret: env.githubClientSecret } }
      : {}),
    ...(env.googleClientId && env.googleClientSecret
      ? { google: { clientId: env.googleClientId, clientSecret: env.googleClientSecret } }
      : {}),
  },
  allowDevTokenPreview: env.allowDevTokenPreview,
  appWebOrigin: env.appWebOrigin,
  allowedOrigins: env.allowedOrigins,
  cookieSecure: env.cookieSecure,
  apiVersion: env.apiVersion,
});

export type AppType = typeof app;
export default app;
