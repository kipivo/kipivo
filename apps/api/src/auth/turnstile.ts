import { APIError, createAuthMiddleware } from "better-auth/api";
import { z } from "zod";

export const turnstileAction = "kipivo_auth";
export interface TurnstileOptions {
  secret: string;
  siteKey: string;
  fetch?: typeof globalThis.fetch;
}
const verification = z.object({
  success: z.boolean(),
  hostname: z.string().optional(),
  action: z.string().optional(),
});

export function checkTurnstile(options: TurnstileOptions, baseUrl: string) {
  const hostname = new URL(baseUrl).hostname;
  return createAuthMiddleware(async (ctx) => {
    const token = ctx.headers?.get("x-captcha-response");
    if (!token || token.length > 2048)
      throw new APIError("FORBIDDEN", { code: "CAPTCHA_REQUIRED" });
    try {
      const response = await (options.fetch ?? fetch)(
        "https://challenges.cloudflare.com/turnstile/v0/siteverify",
        {
          method: "POST",
          body: new URLSearchParams({ secret: options.secret, response: token }),
          redirect: "error",
          signal: AbortSignal.timeout(5000),
        },
      );
      const result = verification.safeParse(response.ok ? await response.json() : null);
      if (
        result.success &&
        result.data.success &&
        result.data.hostname === hostname &&
        result.data.action === turnstileAction
      )
        return;
    } catch {
      // Keep external response contents and secrets out of error messages and logs.
    }
    throw new APIError("FORBIDDEN", { code: "CAPTCHA_INVALID" });
  });
}
