import { randomBytes } from "node:crypto";
import { trustedProxyIps } from "@kipivo/auth/proxy";
import type { SocialProvidersConfig } from "@kipivo/auth/server";
import { databaseEnv } from "@kipivo/db";
import { defineEnv, definePreset, z } from "@voidmix/env";
import type { MailerConfig } from "./mailer.ts";

const loopbackHosts = new Set(["127.0.0.1", "[::1]", "localhost"]);

const origin = z
  .string()
  .refine((value) => {
    const url = URL.parse(value);
    if (!url || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
      return false;
    }
    return (
      url.protocol === "https:" || (url.protocol === "http:" && loopbackHosts.has(url.hostname))
    );
  })
  .transform((value) => new URL(value).origin);

const optionalText = z.preprocess((value) => {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}, z.string().min(1).optional());

const optionalWebhookUrl = z.preprocess(
  (value) => {
    if (typeof value !== "string") return value;
    const trimmed = value.trim();
    return trimmed === "" ? undefined : trimmed;
  },
  z
    .string()
    .refine((value) => {
      const url = URL.parse(value);
      if (!url || url.username || url.password || url.hash) return false;
      return (
        url.protocol === "https:" || (url.protocol === "http:" && loopbackHosts.has(url.hostname))
      );
    })
    .optional(),
);

const optionalFromAddress = z.preprocess(
  (value) => {
    if (typeof value !== "string") return value;
    const trimmed = value.trim();
    return trimmed === "" ? undefined : trimmed;
  },
  z
    .string()
    .refine((value) => {
      if (/[\r\n]/.test(value)) return false;
      const bracketed = value.match(/^[^<>]+<([^<>]+)>$/);
      const address = bracketed ? bracketed[1]!.trim() : value;
      return z.email().safeParse(address).success;
    })
    .optional(),
);

const authEnv = definePreset({
  server: {
    API_TRUSTED_PROXY_IPS: trustedProxyIps.prefault("127.0.0.1,::1"),
    BETTER_AUTH_URL: origin,
    BETTER_AUTH_SECRET: z.string().refine((value) => value.trim().length >= 32),
    GITHUB_CLIENT_ID: optionalText,
    GITHUB_CLIENT_SECRET: optionalText,
    GOOGLE_CLIENT_ID: optionalText,
    GOOGLE_CLIENT_SECRET: optionalText,
    RESEND_API_KEY: optionalText,
    AUTH_EMAIL_FROM: optionalFromAddress,
    AUTH_EMAIL_WEBHOOK_URL: optionalWebhookUrl,
    AUTH_EMAIL_WEBHOOK_SECRET: optionalText,
  },
});

type OptionalAuthVars = {
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  RESEND_API_KEY?: string;
  AUTH_EMAIL_FROM?: string;
  AUTH_EMAIL_WEBHOOK_URL?: string;
  AUTH_EMAIL_WEBHOOK_SECRET?: string;
};

function parseOptionalAuth(env: OptionalAuthVars): {
  socialProviders: SocialProvidersConfig;
  mailer?: MailerConfig;
} {
  const socialProviders: SocialProvidersConfig = {};
  if (Boolean(env.GITHUB_CLIENT_ID) !== Boolean(env.GITHUB_CLIENT_SECRET)) {
    throw new Error("GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET must both be set.");
  }
  if (env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET) {
    socialProviders.github = {
      clientId: env.GITHUB_CLIENT_ID,
      clientSecret: env.GITHUB_CLIENT_SECRET,
    };
  }
  if (Boolean(env.GOOGLE_CLIENT_ID) !== Boolean(env.GOOGLE_CLIENT_SECRET)) {
    throw new Error("GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must both be set.");
  }
  if (env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET) {
    socialProviders.google = {
      clientId: env.GOOGLE_CLIENT_ID,
      clientSecret: env.GOOGLE_CLIENT_SECRET,
    };
  }

  const hasResend = Boolean(env.RESEND_API_KEY || env.AUTH_EMAIL_FROM);
  const hasWebhook = Boolean(env.AUTH_EMAIL_WEBHOOK_URL || env.AUTH_EMAIL_WEBHOOK_SECRET);
  if (hasResend && hasWebhook) {
    throw new Error(
      "Configure either RESEND_API_KEY/AUTH_EMAIL_FROM or AUTH_EMAIL_WEBHOOK_URL, not both.",
    );
  }
  if (Boolean(env.RESEND_API_KEY) !== Boolean(env.AUTH_EMAIL_FROM)) {
    throw new Error("RESEND_API_KEY and AUTH_EMAIL_FROM must both be set.");
  }
  if (env.AUTH_EMAIL_WEBHOOK_SECRET && !env.AUTH_EMAIL_WEBHOOK_URL) {
    throw new Error("AUTH_EMAIL_WEBHOOK_SECRET requires AUTH_EMAIL_WEBHOOK_URL.");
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

  return { socialProviders, mailer };
}

export function loadApiEnv(runtimeEnv: NodeJS.ProcessEnv) {
  const env = defineEnv({ extends: [databaseEnv, authEnv], runtimeEnv });
  return { ...env, ...parseOptionalAuth(env) };
}

export function loadDevAuth(runtimeEnv: NodeJS.ProcessEnv) {
  const env = defineEnv({
    ...authEnv,
    runtimeEnv: {
      API_TRUSTED_PROXY_IPS: runtimeEnv.API_TRUSTED_PROXY_IPS,
      BETTER_AUTH_URL: runtimeEnv.BETTER_AUTH_URL ?? "http://127.0.0.1:3100",
      BETTER_AUTH_SECRET: runtimeEnv.BETTER_AUTH_SECRET ?? randomBytes(32).toString("base64url"),
      GITHUB_CLIENT_ID: runtimeEnv.GITHUB_CLIENT_ID,
      GITHUB_CLIENT_SECRET: runtimeEnv.GITHUB_CLIENT_SECRET,
      GOOGLE_CLIENT_ID: runtimeEnv.GOOGLE_CLIENT_ID,
      GOOGLE_CLIENT_SECRET: runtimeEnv.GOOGLE_CLIENT_SECRET,
      RESEND_API_KEY: runtimeEnv.RESEND_API_KEY,
      AUTH_EMAIL_FROM: runtimeEnv.AUTH_EMAIL_FROM,
      AUTH_EMAIL_WEBHOOK_URL: runtimeEnv.AUTH_EMAIL_WEBHOOK_URL,
      AUTH_EMAIL_WEBHOOK_SECRET: runtimeEnv.AUTH_EMAIL_WEBHOOK_SECRET,
    },
  });
  return { ...env, ...parseOptionalAuth(env) };
}
