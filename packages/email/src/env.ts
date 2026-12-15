import { createEnv, defineEnv, definePreset, env, EnvError, type InferEnv, z } from "@voidmix/env";

export const emailEnv = definePreset({
  id: "email",
  server: {
    RESEND_API_KEY: z.string().trim().regex(/^\S+$/).optional(),
    RESEND_FROM: z.email().optional(),
    SMTP_HOST: z.string().trim().min(1).optional(),
    SMTP_PORT: env.port().optional(),
    SMTP_USER: z.string().optional(),
    SMTP_PASSWORD: z.string().optional(),
    SMTP_FROM: z.email().optional(),
  },
});

export const envs = () => createEnv(emailEnv);

export function loadEmailEnv(runtimeEnv?: Record<string, string | undefined>) {
  const settings = runtimeEnv ? defineEnv({ ...emailEnv, runtimeEnv }) : envs();
  return resolveEmailEnv(settings);
}

export function resolveEmailEnv(settings: Omit<InferEnv<typeof emailEnv>, "_schema">) {
  const {
    RESEND_API_KEY: apiKey,
    RESEND_FROM: resendFrom,
    SMTP_HOST: host,
    SMTP_PORT: port,
    SMTP_FROM: from,
    SMTP_USER: user,
    SMTP_PASSWORD: pass,
  } = settings;

  const smtp = [host, port, from, user, pass].some((value) => value !== undefined);
  if (apiKey || resendFrom) {
    if (smtp) throw new EnvError("Configure only one mail provider, Resend or SMTP.");
    if (!apiKey || !resendFrom) {
      throw new EnvError("Configure RESEND_API_KEY and RESEND_FROM together.");
    }
    return { provider: "resend", apiKey, from: resendFrom } as const;
  }
  if (!smtp) return { provider: "disabled" } as const;
  if (!host || !from || !!user !== !!pass) {
    throw new EnvError(
      "Configure SMTP_HOST and SMTP_FROM, and supply SMTP_USER and SMTP_PASSWORD together.",
    );
  }
  return {
    provider: "smtp",
    host,
    from,
    port: port ?? 587,
    auth: user && pass ? { user, pass } : undefined,
  } as const;
}

export type EmailEnv = ReturnType<typeof resolveEmailEnv>;
