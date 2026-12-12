import { createAuthClient as createBetterAuthClientRaw } from "better-auth/client";
import { magicLinkClient } from "better-auth/client/plugins";
import { z } from "zod";
import {
  AuthSessionSchema,
  buildNativeBrowserAuthUrl,
  CloudDeviceSummarySchema,
  createPkcePair,
  EmailSignInInputSchema,
  EmailSignUpInputSchema,
  MagicLinkRequestInputSchema,
  MagicLinkVerifyInputSchema,
  NATIVE_AUTH_CALLBACK_URL,
  NativeAuthExchangeInputSchema,
  NativeAuthExchangeOutputSchema,
  parseNativeAuthCallback,
  PasswordResetConfirmInputSchema,
  PasswordResetRequestInputSchema,
  RegisterDeviceInputSchema,
  type AuthSession,
  type CloudDeviceSummary,
  type EmailSignInInput,
  type EmailSignUpInput,
  type MagicLinkRequestInput,
  type MagicLinkVerifyInput,
  type NativeAuthExchangeInput,
  type NativeAuthExchangeOutput,
  type PasswordResetConfirmInput,
  type PasswordResetRequestInput,
  type PkcePair,
  type RegisterDeviceInput,
} from "../shared/index.js";

export interface AuthClientOptions {
  apiBaseUrl: string;
  fetchImpl?: typeof fetch;
  getAccessToken?: () => string | null | Promise<string | null>;
}

/**
 * Direct Better Auth client instance (with `magicLinkClient()` plugin) for callers
 * that want raw Better Auth methods alongside Kipivo's typed `createAuthClient` facade.
 */
export function createKipivoBetterAuthClient(options: { baseURL?: string }) {
  return createBetterAuthClientRaw({
    ...(options.baseURL ? { baseURL: options.baseURL } : {}),
    plugins: [magicLinkClient()],
  });
}

export class AuthApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "AuthApiError";
    this.status = status;
    this.code = code;
  }
}

export interface AuthClient {
  signUpWithEmail(input: EmailSignUpInput): Promise<AuthSession>;
  signInWithEmail(input: EmailSignInInput): Promise<AuthSession>;
  requestMagicLink(
    input: MagicLinkRequestInput,
  ): Promise<{ ok: true; devToken?: string; expiresAt: string }>;
  verifyMagicLink(input: MagicLinkVerifyInput): Promise<AuthSession>;
  requestPasswordReset(
    input: PasswordResetRequestInput,
  ): Promise<{ ok: true; devToken?: string; expiresAt?: string }>;
  confirmPasswordReset(input: PasswordResetConfirmInput): Promise<{ ok: true }>;
  signOut(): Promise<void>;
  getSession(): Promise<AuthSession | null>;
  exchangeNativeAuthCode(input: NativeAuthExchangeInput): Promise<NativeAuthExchangeOutput>;
  listDevices(): Promise<CloudDeviceSummary[]>;
  registerDevice(input: RegisterDeviceInput): Promise<CloudDeviceSummary>;
  revokeDevice(deviceId: string): Promise<void>;
}

export function createAuthClient(options: AuthClientOptions): AuthClient {
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  const baseUrl = options.apiBaseUrl.replace(/\/+$/, "");

  async function requestJson<T>(
    pathname: string,
    init: { method: "GET" | "POST" | "DELETE"; body?: unknown },
    schema: z.ZodType<T>,
  ): Promise<T> {
    const headers: Record<string, string> = {
      accept: "application/json",
    };
    if (init.body !== undefined) {
      headers["content-type"] = "application/json";
    }
    const token = options.getAccessToken ? await options.getAccessToken() : null;
    if (token) {
      headers.authorization = `Bearer ${token}`;
    }

    const res = await fetchFn(`${baseUrl}${pathname}`, {
      method: init.method,
      headers,
      credentials: "include",
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });

    if (!res.ok) {
      let code = "AUTH_REQUEST_FAILED";
      let message = `Auth request failed with status ${res.status}`;
      try {
        const errBody = (await res.json()) as { code?: string; message?: string };
        if (typeof errBody.code === "string") code = errBody.code;
        if (typeof errBody.message === "string") message = errBody.message;
      } catch {
        // Fallback to status text
      }
      throw new AuthApiError(res.status, code, message);
    }

    const data: unknown = await res.json();
    return schema.parse(data);
  }

  return {
    async signUpWithEmail(input) {
      const parsed = EmailSignUpInputSchema.parse(input);
      return requestJson(
        "/api/auth/sign-up/email",
        { method: "POST", body: parsed },
        AuthSessionSchema,
      );
    },
    async signInWithEmail(input) {
      const parsed = EmailSignInInputSchema.parse(input);
      return requestJson(
        "/api/auth/sign-in/email",
        { method: "POST", body: parsed },
        AuthSessionSchema,
      );
    },
    async requestMagicLink(input) {
      const parsed = MagicLinkRequestInputSchema.parse(input);
      return requestJson(
        "/api/auth/magic-link/request",
        { method: "POST", body: parsed },
        z.object({
          ok: z.literal(true),
          devToken: z.string().optional(),
          expiresAt: z.string().min(1),
        }),
      );
    },
    async verifyMagicLink(input) {
      const parsed = MagicLinkVerifyInputSchema.parse(input);
      return requestJson(
        "/api/auth/magic-link/verify",
        { method: "POST", body: parsed },
        AuthSessionSchema,
      );
    },
    async requestPasswordReset(input) {
      const parsed = PasswordResetRequestInputSchema.parse(input);
      return requestJson(
        "/api/auth/password-reset/request",
        { method: "POST", body: parsed },
        z.object({
          ok: z.literal(true),
          devToken: z.string().optional(),
          expiresAt: z.string().optional(),
        }),
      );
    },
    async confirmPasswordReset(input) {
      const parsed = PasswordResetConfirmInputSchema.parse(input);
      return requestJson(
        "/api/auth/password-reset/confirm",
        { method: "POST", body: parsed },
        z.object({ ok: z.literal(true) }),
      );
    },
    async signOut() {
      await requestJson(
        "/api/auth/sign-out",
        { method: "POST", body: {} },
        z.object({ ok: z.boolean() }),
      );
    },
    async getSession() {
      return requestJson("/api/auth/session", { method: "GET" }, AuthSessionSchema.nullable());
    },
    async exchangeNativeAuthCode(input) {
      const parsed = NativeAuthExchangeInputSchema.parse(input);
      return requestJson(
        "/api/auth/native/exchange",
        { method: "POST", body: parsed },
        NativeAuthExchangeOutputSchema,
      );
    },
    async listDevices() {
      return requestJson("/api/auth/devices", { method: "GET" }, z.array(CloudDeviceSummarySchema));
    },
    async registerDevice(input) {
      const parsed = RegisterDeviceInputSchema.parse(input);
      return requestJson(
        "/api/auth/devices",
        { method: "POST", body: parsed },
        CloudDeviceSummarySchema,
      );
    },
    async revokeDevice(deviceId) {
      await requestJson(
        `/api/auth/devices/${encodeURIComponent(deviceId)}`,
        { method: "DELETE" },
        z.object({ ok: z.boolean() }),
      );
    },
  };
}

export interface PendingNativeBrowserAuth {
  authorizeUrl: string;
  pkce: PkcePair;
  redirectUri: string;
  completeCallback(
    callbackUrl: string,
  ): { ok: true; code: string; codeVerifier: string } | { ok: false; reason: string };
}

export async function startNativeBrowserAuth(input: {
  webOrigin: string;
  surface: "desktop" | "mobile" | "cli";
  redirectUri?: string;
}): Promise<PendingNativeBrowserAuth> {
  const pkce = await createPkcePair();
  const redirectUri = input.redirectUri ?? NATIVE_AUTH_CALLBACK_URL;
  const authorizeUrl = buildNativeBrowserAuthUrl({
    webOrigin: input.webOrigin,
    surface: input.surface,
    codeChallenge: pkce.codeChallenge,
    state: pkce.state,
    redirectUri,
  });

  return {
    authorizeUrl,
    pkce,
    redirectUri,
    completeCallback(callbackUrl) {
      const parsed = parseNativeAuthCallback(callbackUrl, pkce.state);
      if (!parsed.ok) return parsed;
      return { ok: true, code: parsed.code, codeVerifier: pkce.codeVerifier };
    },
  };
}
