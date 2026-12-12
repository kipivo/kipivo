import { z } from "zod";

export const AUTH_ROUTES = {
  signIn: "/sign-in",
  signUp: "/sign-up",
  forgotPassword: "/forgot-password",
  resetPassword: "/reset-password",
  twoFactor: "/two-factor",
  desktopSignIn: "/desktop-sign-in",
  mobileSignIn: "/mobile-sign-in",
  cliSignIn: "/cli-sign-in",
  oauthConsent: "/oauth/consent",
} as const;

export const NATIVE_AUTH_SCHEME = "kipivo";
export const NATIVE_AUTH_CALLBACK_URL = `${NATIVE_AUTH_SCHEME}://auth/callback`;

export const AuthClientSurfaceSchema = z.enum(["web", "desktop", "mobile", "cli"]);
export type AuthClientSurface = z.infer<typeof AuthClientSurfaceSchema>;

export const EmailSignUpInputSchema = z.object({
  email: z.string().email(),
  password: z.string().min(10).max(128),
  name: z.string().min(1).max(80),
});
export type EmailSignUpInput = z.infer<typeof EmailSignUpInputSchema>;

export const EmailSignInInputSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1).max(128),
});
export type EmailSignInInput = z.infer<typeof EmailSignInInputSchema>;

export const MagicLinkRequestInputSchema = z.object({
  email: z.string().email(),
  name: z.string().min(1).max(80).optional(),
});
export type MagicLinkRequestInput = z.infer<typeof MagicLinkRequestInputSchema>;

export const MagicLinkVerifyInputSchema = z.object({
  token: z.string().min(16),
});
export type MagicLinkVerifyInput = z.infer<typeof MagicLinkVerifyInputSchema>;

export const PasswordResetRequestInputSchema = z.object({
  email: z.string().email(),
});
export type PasswordResetRequestInput = z.infer<typeof PasswordResetRequestInputSchema>;

export const PasswordResetConfirmInputSchema = z.object({
  token: z.string().min(16),
  newPassword: z.string().min(10).max(128),
});
export type PasswordResetConfirmInput = z.infer<typeof PasswordResetConfirmInputSchema>;

export const OAuthProviderSchema = z.enum(["github", "google"]);
export type OAuthProvider = z.infer<typeof OAuthProviderSchema>;

export const RegisterDeviceInputSchema = z.object({
  label: z.string().min(1).max(80),
  surface: AuthClientSurfaceSchema,
  publicKeyFingerprint: z.string().min(16),
});
export type RegisterDeviceInput = z.infer<typeof RegisterDeviceInputSchema>;

export const AuthUserSchema = z.object({
  id: z.string().min(1),
  email: z.string().email(),
  name: z.string().min(1),
  emailVerified: z.boolean(),
  createdAt: z.string().min(1),
});
export type AuthUser = z.infer<typeof AuthUserSchema>;

export const AuthSessionSchema = z.object({
  sessionId: z.string().min(1),
  user: AuthUserSchema,
  expiresAt: z.string().min(1),
});
export type AuthSession = z.infer<typeof AuthSessionSchema>;

export const CloudDeviceSummarySchema = z.object({
  deviceId: z.string().min(1),
  label: z.string().min(1),
  surface: AuthClientSurfaceSchema,
  publicKeyFingerprint: z.string().min(1),
  lastSeenAt: z.string().min(1).nullable(),
  revokedAt: z.string().min(1).nullable(),
});
export type CloudDeviceSummary = z.infer<typeof CloudDeviceSummarySchema>;

export const NativeAuthExchangeInputSchema = z.object({
  code: z.string().min(16),
  codeVerifier: z.string().min(43).max(128),
  redirectUri: z.string().min(1),
  surface: z.enum(["desktop", "mobile", "cli"]),
});
export type NativeAuthExchangeInput = z.infer<typeof NativeAuthExchangeInputSchema>;

export const NativeAuthExchangeOutputSchema = z.object({
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1).optional(),
  expiresAt: z.string().min(1),
  user: AuthUserSchema,
});
export type NativeAuthExchangeOutput = z.infer<typeof NativeAuthExchangeOutputSchema>;

export interface PkcePair {
  codeVerifier: string;
  codeChallenge: string;
  codeChallengeMethod: "S256";
  state: string;
}

export async function createPkcePair(): Promise<PkcePair> {
  const verifierBytes = new Uint8Array(32);
  const stateBytes = new Uint8Array(24);
  crypto.getRandomValues(verifierBytes);
  crypto.getRandomValues(stateBytes);

  const codeVerifier = toBase64Url(verifierBytes);
  const state = toBase64Url(stateBytes);
  const codeChallenge = await computeS256Challenge(codeVerifier);

  return {
    codeVerifier,
    codeChallenge,
    codeChallengeMethod: "S256",
    state,
  };
}

export async function computeS256Challenge(codeVerifier: string): Promise<string> {
  const data = new TextEncoder().encode(codeVerifier);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return toBase64Url(new Uint8Array(digest));
}

export function buildNativeBrowserAuthUrl(input: {
  webOrigin: string;
  surface: "desktop" | "mobile" | "cli";
  codeChallenge: string;
  state: string;
  redirectUri?: string;
}): string {
  const route =
    input.surface === "desktop"
      ? AUTH_ROUTES.desktopSignIn
      : input.surface === "mobile"
        ? AUTH_ROUTES.mobileSignIn
        : AUTH_ROUTES.cliSignIn;
  const url = new URL(route, input.webOrigin);
  url.searchParams.set("code_challenge", input.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", input.state);
  url.searchParams.set("redirect_uri", input.redirectUri ?? NATIVE_AUTH_CALLBACK_URL);
  return url.toString();
}

export function parseNativeAuthCallback(
  callbackUrl: string,
  expectedState: string,
): { ok: true; code: string } | { ok: false; reason: string } {
  let parsed: URL;
  try {
    parsed = new URL(callbackUrl);
  } catch {
    return { ok: false, reason: "Malformed callback URL" };
  }

  const error = parsed.searchParams.get("error");
  if (error) {
    return { ok: false, reason: `Auth provider error: ${error}` };
  }

  const state = parsed.searchParams.get("state");
  if (!state || state !== expectedState) {
    return { ok: false, reason: "OAuth state mismatch" };
  }

  const code = parsed.searchParams.get("code");
  if (!code || code.length < 16) {
    return { ok: false, reason: "Missing or invalid authorization code" };
  }

  return { ok: true, code };
}

export function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}
