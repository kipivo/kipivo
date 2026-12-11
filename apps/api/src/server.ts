import { createPostgresDb } from "@kipivo/db";
import { createCloudApiApp } from "./app.js";
import { loadApiEnv } from "./env.js";
import { PgCloudApiStore, PgNativeAuthCodeStore } from "./store/index.js";

const env = loadApiEnv();

const pgHandle = env.databaseUrl
  ? createPostgresDb(env.databaseUrl, {
      maxConnections: env.databaseMaxConnections,
    })
  : null;

const app = createCloudApiApp({
  ...(pgHandle
    ? {
        store: new PgCloudApiStore(pgHandle.db),
        authCodes: new PgNativeAuthCodeStore(pgHandle.db),
      }
    : {}),
  allowedOrigins: env.allowedOrigins,
  cookieSecure: env.cookieSecure,
  apiVersion: env.apiVersion,
});

export type AppType = typeof app;
export default app;
