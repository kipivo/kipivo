import { createCloudApiApp } from "./app.js";
import { loadApiEnv } from "./env.js";

const env = loadApiEnv();
const app = createCloudApiApp({
  allowedOrigins: env.allowedOrigins,
  cookieSecure: env.cookieSecure,
  apiVersion: env.apiVersion,
});

export type AppType = typeof app;
export default app;
