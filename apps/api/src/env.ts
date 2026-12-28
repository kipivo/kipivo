import { randomBytes } from "node:crypto";
import type { SocialProvidersConfig } from "@kipivo/auth/server";
import { loadApiEnv as loadSettings, readApiSettings } from "@kipivo/config/env";
import { serviceAddress } from "@kipivo/config/services";
import type { MailerConfig } from "./mailer.js";

function integrations(env: ReturnType<typeof readApiSettings>) {
  const socialProviders: SocialProvidersConfig = {};
  if (env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET) {
    socialProviders.github = {
      clientId: env.GITHUB_CLIENT_ID,
      clientSecret: env.GITHUB_CLIENT_SECRET,
    };
  }
  if (env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET) {
    socialProviders.google = {
      clientId: env.GOOGLE_CLIENT_ID,
      clientSecret: env.GOOGLE_CLIENT_SECRET,
    };
  }

  let mailer: MailerConfig | undefined;
  if (env.RESEND_API_KEY && env.AUTH_EMAIL_FROM) {
    mailer = { kind: "resend", apiKey: env.RESEND_API_KEY, from: env.AUTH_EMAIL_FROM };
  } else if (env.AUTH_EMAIL_WEBHOOK_URL) {
    mailer = {
      kind: "webhook",
      url: env.AUTH_EMAIL_WEBHOOK_URL,
      secret: env.AUTH_EMAIL_WEBHOOK_SECRET,
    };
  }

  const relay =
    env.RELAY_URL && env.RELAY_TICKET_SECRET
      ? {
          url: serviceAddress("relay", { RELAY_URL: env.RELAY_URL }).origin,
          ticketSecret: env.RELAY_TICKET_SECRET,
        }
      : undefined;

  return { socialProviders, mailer, relay };
}

export function loadApiEnv(runtimeEnv: NodeJS.ProcessEnv) {
  const env = loadSettings(runtimeEnv);
  return { ...env, ...integrations(env) };
}

export function loadDevAuth(runtimeEnv: NodeJS.ProcessEnv) {
  const env = readApiSettings(runtimeEnv, () => randomBytes(32).toString("base64url"));
  return { ...env, ...integrations(env) };
}
