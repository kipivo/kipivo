import {
  EmailSignInInputSchema,
  EmailSignUpInputSchema,
  MagicLinkRequestInputSchema,
  MagicLinkVerifyInputSchema,
  NATIVE_AUTH_CALLBACK_URL,
  NativeAuthExchangeInputSchema,
  OAuthProviderSchema,
  PasswordResetConfirmInputSchema,
  PasswordResetRequestInputSchema,
} from "@kipivo/auth";
import { Hono, type Context } from "hono";
import { z } from "zod";
import type { AuthService } from "../services/auth.service.js";
import type { DeviceService } from "../services/device.service.js";

const NativeIssueInputSchema = z.object({
  surface: z.enum(["desktop", "mobile", "cli"]),
  codeChallenge: z.string().min(43).max(128),
  redirectUri: z.string().refine((value) => {
    if (value === NATIVE_AUTH_CALLBACK_URL) return true;
    const url = URL.parse(value);
    return (
      !!url &&
      Number(url.port) > 0 &&
      (url.pathname === "/callback" || url.pathname === "/auth/callback") &&
      value === `http://127.0.0.1:${url.port}${url.pathname}`
    );
  }, "Unsupported native callback"),
});

const DeviceRegisterInputSchema = z.object({
  label: z.string().min(1).max(80),
  surface: z.enum(["web", "desktop", "mobile", "cli"]),
  publicKeyFingerprint: z.string().min(16),
});

function appendCookies(c: Context, cookies: readonly string[]): void {
  for (const cookie of cookies) {
    c.header("Set-Cookie", cookie, { append: true });
  }
}

export function createAuthRoutes(deps: {
  authService: AuthService;
  deviceService: DeviceService;
  cookieSecure: boolean;
}): Hono {
  const { authService, deviceService } = deps;
  const routes = new Hono();

  routes.post("/sign-up/email", async (c) => {
    const parsed = EmailSignUpInputSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({ code: "INVALID_INPUT", message: parsed.error.message }, 400);
    }

    const result = await authService.signUpWithEmail(parsed.data);
    if (!result.ok) {
      return c.json({ code: result.code, message: result.message }, result.status);
    }

    appendCookies(c, result.data.setCookies);
    if (result.data.rawToken) {
      c.header("X-Kipivo-Access-Token", result.data.rawToken);
    }
    return c.json(result.data.session, 200);
  });

  routes.post("/sign-in/email", async (c) => {
    const parsed = EmailSignInInputSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({ code: "INVALID_INPUT", message: parsed.error.message }, 400);
    }

    const result = await authService.signInWithEmail(parsed.data);
    if (!result.ok) {
      return c.json({ code: result.code, message: result.message }, result.status);
    }

    appendCookies(c, result.data.setCookies);
    if (result.data.rawToken) {
      c.header("X-Kipivo-Access-Token", result.data.rawToken);
    }
    return c.json(result.data.session, 200);
  });

  routes.post("/sign-out", async (c) => {
    const { setCookies } = await authService.signOutFromRequest(c.req.raw);
    appendCookies(c, setCookies);
    return c.json({ ok: true }, 200);
  });

  routes.get("/session", async (c) => {
    const { resolved, setCookies } = await authService.readSession(c.req.raw);
    appendCookies(c, setCookies);
    c.header("Cache-Control", "no-store");
    return c.json(resolved?.session ?? null, 200);
  });

  routes.post("/native/issue", async (c) => {
    const resolved = await authService.resolveSessionFromRequest(c.req.raw);
    if (!resolved) {
      return c.json({ code: "UNAUTHORIZED", message: "Sign in required" }, 401);
    }

    const parsed = NativeIssueInputSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({ code: "INVALID_INPUT", message: parsed.error.message }, 400);
    }

    const issued = await authService.issueNativeCode({
      userId: resolved.session.user.id,
      surface: parsed.data.surface,
      codeChallenge: parsed.data.codeChallenge,
      redirectUri: parsed.data.redirectUri,
    });
    return c.json(issued, 200);
  });

  routes.post("/native/exchange", async (c) => {
    const parsed = NativeAuthExchangeInputSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({ code: "INVALID_INPUT", message: parsed.error.message }, 400);
    }

    const result = await authService.exchangeNativeCode(parsed.data);
    if (!result.ok) {
      return c.json({ code: result.code, message: result.message }, result.status);
    }

    return c.json(result.data, 200);
  });

  routes.post("/magic-link/request", async (c) => {
    const parsed = MagicLinkRequestInputSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({ code: "INVALID_INPUT", message: parsed.error.message }, 400);
    }

    const result = await authService.requestMagicLink({
      email: parsed.data.email,
      ...(parsed.data.name ? { name: parsed.data.name } : {}),
    });
    if (!result.ok) {
      return c.json({ code: result.code, message: result.message }, result.status);
    }
    return c.json(result.data, 200);
  });

  routes.post("/magic-link/verify", async (c) => {
    const parsed = MagicLinkVerifyInputSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({ code: "INVALID_INPUT", message: parsed.error.message }, 400);
    }

    const result = await authService.verifyMagicLink(parsed.data.token);
    if (!result.ok) {
      return c.json({ code: result.code, message: result.message }, result.status);
    }

    appendCookies(c, result.data.setCookies);
    if (result.data.rawToken) {
      c.header("X-Kipivo-Access-Token", result.data.rawToken);
    }
    return c.json(result.data.session, 200);
  });

  routes.post("/password-reset/request", async (c) => {
    const parsed = PasswordResetRequestInputSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({ code: "INVALID_INPUT", message: parsed.error.message }, 400);
    }

    const result = await authService.requestPasswordReset(parsed.data.email);
    if (!result.ok) {
      return c.json({ code: result.code, message: result.message }, result.status);
    }
    return c.json(result.data, 200);
  });

  routes.post("/password-reset/confirm", async (c) => {
    const parsed = PasswordResetConfirmInputSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({ code: "INVALID_INPUT", message: parsed.error.message }, 400);
    }

    const result = await authService.confirmPasswordReset(parsed.data);
    if (!result.ok) {
      return c.json({ code: result.code, message: result.message }, result.status);
    }

    return c.json(result.data, 200);
  });

  routes.get("/oauth/:provider/start", async (c) => {
    const parsed = OAuthProviderSchema.safeParse(c.req.param("provider"));
    if (!parsed.success) {
      return c.json({ code: "UNSUPPORTED_PROVIDER", message: "Unsupported OAuth provider" }, 400);
    }

    const reqUrl = new URL(c.req.url);
    const forwardedProto = c.req.header("x-forwarded-proto")?.split(",")[0]?.trim();
    const forwardedHost = c.req.header("x-forwarded-host")?.split(",")[0]?.trim();
    const callbackBaseUrl =
      forwardedProto && forwardedHost
        ? `${forwardedProto}://${forwardedHost}`
        : `${reqUrl.protocol}//${reqUrl.host}`;
    const redirectTo = reqUrl.searchParams.get("redirect_to") ?? `${callbackBaseUrl}/devices`;
    const started = await authService.oauth.startOAuth({
      provider: parsed.data,
      redirectTo,
      callbackBaseUrl,
    });
    if (!started.ok) {
      return c.json({ code: started.code, message: started.message }, started.status);
    }

    appendCookies(c, started.data.setCookies);
    if (reqUrl.searchParams.get("format") === "json") {
      return c.json(
        {
          authorizationUrl: started.data.authorizationUrl,
          state: started.data.state,
          mode: started.data.mode,
        },
        200,
      );
    }
    return c.redirect(started.data.authorizationUrl, 302);
  });

  routes.get("/oauth/:provider/callback", async (c) => {
    const parsed = OAuthProviderSchema.safeParse(c.req.param("provider"));
    if (!parsed.success) {
      return c.json({ code: "UNSUPPORTED_PROVIDER", message: "Unsupported OAuth provider" }, 400);
    }

    const reqUrl = new URL(c.req.url);
    const state = reqUrl.searchParams.get("state") ?? "";
    const code = reqUrl.searchParams.get("code") ?? "";

    const result = await authService.oauth.completeDevOAuthCallback({
      provider: parsed.data,
      state,
      code,
    });
    if (!result.ok) {
      return c.json({ code: result.code, message: result.message }, result.status);
    }

    appendCookies(c, result.data.issued.setCookies);
    if (result.data.issued.rawToken) {
      c.header("X-Kipivo-Access-Token", result.data.issued.rawToken);
    }

    if (reqUrl.searchParams.get("format") === "json") {
      return c.json(result.data.issued.session, 200);
    }
    return c.redirect(result.data.redirectTo, 302);
  });

  routes.get("/devices", async (c) => {
    const resolved = await authService.resolveSessionFromRequest(c.req.raw);
    if (!resolved) {
      return c.json({ code: "UNAUTHORIZED", message: "Sign in required" }, 401);
    }
    return c.json(await deviceService.listDevices(resolved.session.user.id), 200);
  });

  routes.post("/devices", async (c) => {
    const resolved = await authService.resolveSessionFromRequest(c.req.raw);
    if (!resolved) {
      return c.json({ code: "UNAUTHORIZED", message: "Sign in required" }, 401);
    }
    const parsed = DeviceRegisterInputSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      return c.json({ code: "INVALID_INPUT", message: parsed.error.message }, 400);
    }
    const created = await deviceService.registerDevice(resolved.session.user.id, parsed.data);
    return c.json(created, 200);
  });

  routes.delete("/devices/:deviceId", async (c) => {
    const resolved = await authService.resolveSessionFromRequest(c.req.raw);
    if (!resolved) {
      return c.json({ code: "UNAUTHORIZED", message: "Sign in required" }, 401);
    }
    const ok = await deviceService.revokeDevice(resolved.session.user.id, c.req.param("deviceId"));
    if (!ok) {
      return c.json({ code: "NOT_FOUND", message: "Device not found" }, 404);
    }
    return c.json({ ok: true }, 200);
  });

  // Delegate all canonical Better Auth endpoints (/get-session, /callback/:provider,
  // /sign-in/social, /sign-in/magic-link, /magic-link/verify, /ok, etc.) directly to Better Auth.
  routes.all("/*", (c) => authService.handleBetterAuthRequest(c.req.raw));

  return routes;
}
