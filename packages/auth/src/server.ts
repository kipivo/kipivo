import type { Database } from "@kipivo/db";
import * as schema from "@kipivo/db/schema";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { betterAuth } from "better-auth/minimal";
import { clientIpHeader } from "./proxy.ts";

export interface AuthSettings {
  baseURL: string;
  secret: string;
}

export function createAuth(db: Database, { baseURL, secret }: AuthSettings) {
  return betterAuth({
    appName: "Kipivo",
    baseURL,
    trustedOrigins: [baseURL],
    secret,
    database: drizzleAdapter(db, { provider: "pg", schema, transaction: true }),
    emailAndPassword: { enabled: true, revokeSessionsOnPasswordReset: true },
    session: { cookieCache: { enabled: false } },
    advanced: {
      cookiePrefix: "kipivo",
      disableOriginCheck: false,
      ipAddress: { ipAddressHeaders: [clientIpHeader] },
    },
    logger: { disabled: true },
    telemetry: { enabled: false },
  });
}
