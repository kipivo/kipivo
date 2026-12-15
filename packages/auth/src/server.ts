import type { Database } from "@kipivo/db";
import * as schema from "@kipivo/db/schema";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";

function authOrigin(value: string | undefined) {
  const url = value && URL.parse(value);
  if (
    !url ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    !(
      url.protocol === "https:" ||
      (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
    )
  ) {
    throw new Error("BETTER_AUTH_URL must be an HTTPS origin or a local HTTP origin");
  }
  return url.origin;
}

export function createAuth(db: Database, baseURL: string | undefined, secret: string | undefined) {
  if (!secret || secret.trim().length < 32) {
    throw new Error("BETTER_AUTH_SECRET must contain at least 32 characters");
  }
  const origin = authOrigin(baseURL);
  return betterAuth({
    appName: "Kipivo Next",
    baseURL: origin,
    // Vite forwards the browser's original Origin header to the loopback API.
    trustedOrigins: origin === "http://127.0.0.1:3001" ? ["http://127.0.0.1:5173"] : [],
    secret,
    database: drizzleAdapter(db, { provider: "pg", schema, transaction: true }),
    emailAndPassword: { enabled: true },
    // Keep origin validation enabled even when Better Auth detects a test runner.
    advanced: { cookiePrefix: "kipivo-next", disableOriginCheck: false },
    logger: { disabled: true },
    telemetry: { enabled: false },
  });
}
