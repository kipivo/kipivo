import type {
  AuthSession,
  AuthUser,
  EmailSignInInput,
  EmailSignUpInput,
  NativeAuthExchangeInput,
  OAuthProvider,
} from "@kipivo/auth";
import type { NativeAuthCodeStore } from "@kipivo/auth/server";
import { extractTokenFromRequest } from "../lib/cookie.js";
import {
  generateEntityId,
  generateOpaqueToken,
  hashPassword,
  sha256Hex,
  verifyPassword,
} from "../lib/crypto.js";
import { DevOutboxEmailDelivery, type EmailDeliveryPort } from "../lib/email.js";
import type { CloudApiStore, StoredUserRecord } from "../store/types.js";

export const SESSION_TTL_MS = 7 * 24 * 60 * 60_000;
export const SESSION_TTL_SECONDS = Math.floor(SESSION_TTL_MS / 1000);
export const ONE_TIME_TOKEN_TTL_MS = 15 * 60_000;

export interface ResolvedSession {
  tokenHash: string;
  session: AuthSession;
}

export interface IssuedSession {
  rawToken: string;
  session: AuthSession;
}

export interface NativeCodeIssueInput {
  userId: string;
  surface: "desktop" | "mobile" | "cli";
  codeChallenge: string;
  redirectUri: string;
}

export interface OneTimeTokenRecord {
  email: string;
  name?: string;
  expiresAtMs: number;
  used: boolean;
}

export interface OAuthStateRecord {
  provider: OAuthProvider;
  redirectTo: string;
  callbackUrl: string;
  expiresAtMs: number;
}

export interface OAuthProviderConfig {
  clientId?: string;
  clientSecret?: string;
}

export type ServiceResult<T> =
  | { ok: true; data: T }
  | { ok: false; status: 400 | 401 | 403 | 404 | 409 | 503; code: string; message: string };

export class AuthService {
  readonly #store: CloudApiStore;
  readonly #authCodes: NativeAuthCodeStore;
  readonly #nowMs: () => number;
  readonly #allowDevTokenPreview: boolean;
  readonly #oauthConfigs: Partial<Record<OAuthProvider, OAuthProviderConfig>>;
  readonly #emailDelivery: EmailDeliveryPort | null;
  readonly #appWebOrigin: string;
  readonly #fetchImpl: typeof fetch;
  readonly #magicLinks = new Map<string, OneTimeTokenRecord>();
  readonly #passwordResets = new Map<string, OneTimeTokenRecord>();

  constructor(deps: {
    store: CloudApiStore;
    authCodes: NativeAuthCodeStore;
    nowMs: () => number;
    allowDevTokenPreview?: boolean;
    oauthConfigs?: Partial<Record<OAuthProvider, OAuthProviderConfig>>;
    emailDelivery?: EmailDeliveryPort | null;
    appWebOrigin?: string;
    fetchImpl?: typeof fetch;
  }) {
    this.#store = deps.store;
    this.#authCodes = deps.authCodes;
    this.#nowMs = deps.nowMs;
    this.#allowDevTokenPreview = deps.allowDevTokenPreview ?? false;
    this.#oauthConfigs = deps.oauthConfigs ?? {};
    this.#emailDelivery =
      deps.emailDelivery !== undefined
        ? deps.emailDelivery
        : this.#allowDevTokenPreview
          ? new DevOutboxEmailDelivery()
          : null;
    this.#appWebOrigin = (deps.appWebOrigin ?? "https://kipivo.com").replace(/\/+$/, "");
    this.#fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  }

  async signUpWithEmail(input: EmailSignUpInput): Promise<ServiceResult<IssuedSession>> {
    const existing = await this.#store.findUserByEmail(input.email);
    if (existing) {
      return {
        ok: false,
        status: 409,
        code: "EMAIL_EXISTS",
        message: "Account already exists",
      };
    }

    const user: StoredUserRecord = {
      id: generateEntityId("usr"),
      email: input.email.toLowerCase(),
      name: input.name,
      emailVerified: false,
      createdAt: new Date(this.#nowMs()).toISOString(),
      passwordHash: hashPassword(input.password),
    };
    await this.#store.createUser(user);
    const issued = await this.#issueSession(user);
    return { ok: true, data: issued };
  }

  async signInWithEmail(input: EmailSignInInput): Promise<ServiceResult<IssuedSession>> {
    const user = await this.#store.findUserByEmail(input.email);
    if (!user || !verifyPassword(input.password, user.passwordHash)) {
      return {
        ok: false,
        status: 401,
        code: "INVALID_CREDENTIALS",
        message: "Invalid email or password",
      };
    }

    const issued = await this.#issueSession(user);
    return { ok: true, data: issued };
  }

  async signOutFromRequest(req: Request): Promise<void> {
    const resolved = await this.resolveSessionFromRequest(req);
    if (resolved) {
      await this.#store.deleteSessionByTokenHash(resolved.tokenHash);
    }
  }

  async resolveSessionFromRequest(req: Request): Promise<ResolvedSession | null> {
    const rawToken = extractTokenFromRequest(req);
    if (!rawToken) return null;

    const tokenHash = sha256Hex(rawToken);
    const stored = await this.#store.findSessionByTokenHash(tokenHash);
    if (!stored || Date.parse(stored.expiresAt) < this.#nowMs()) {
      return null;
    }

    const user = await this.#store.findUserById(stored.userId);
    if (!user) return null;

    return {
      tokenHash,
      session: {
        sessionId: stored.sessionId,
        user: stripPassword(user),
        expiresAt: stored.expiresAt,
      },
    };
  }

  async issueNativeCode(input: NativeCodeIssueInput): Promise<{ code: string; expiresAt: string }> {
    const issued = await this.#authCodes.issue(input);
    return {
      code: issued.code,
      expiresAt: new Date(issued.expiresAtMs).toISOString(),
    };
  }

  async exchangeNativeCode(
    input: NativeAuthExchangeInput,
  ): Promise<ServiceResult<{ accessToken: string; expiresAt: string; user: AuthUser }>> {
    const consumed = await this.#authCodes.consume(input);
    if (!consumed.ok) {
      return {
        ok: false,
        status: 401,
        code: consumed.code,
        message: consumed.message,
      };
    }

    const user = await this.#store.findUserById(consumed.userId);
    if (!user) {
      return {
        ok: false,
        status: 404,
        code: "USER_NOT_FOUND",
        message: "User not found",
      };
    }

    const issued = await this.#issueSession(user);
    return {
      ok: true,
      data: {
        accessToken: issued.rawToken,
        expiresAt: issued.session.expiresAt,
        user: issued.session.user,
      },
    };
  }

  async requestMagicLink(input: {
    email: string;
    name?: string;
  }): Promise<ServiceResult<{ ok: true; expiresAt: string; devToken?: string }>> {
    if (!this.#emailDelivery) {
      return {
        ok: false,
        status: 503,
        code: "EMAIL_DELIVERY_UNAVAILABLE",
        message: "Magic link sign-in is disabled because email delivery is not configured",
      };
    }

    const email = input.email.trim().toLowerCase();
    const rawToken = generateOpaqueToken(24);
    const tokenHash = sha256Hex(rawToken);
    const expiresAtMs = this.#nowMs() + ONE_TIME_TOKEN_TTL_MS;
    this.#magicLinks.set(tokenHash, {
      email,
      ...(input.name ? { name: input.name } : {}),
      expiresAtMs,
      used: false,
    });

    const signInLink = `${this.#appWebOrigin}/sign-in?magic_token=${encodeURIComponent(rawToken)}`;
    await this.#emailDelivery.send({
      to: email,
      subject: "Your Kipivo one-time sign-in link",
      text: `Use this one-time token (valid for 15 minutes) to sign in to Kipivo: ${rawToken}\nOr open: ${signInLink}`,
      html: `<p>Use this one-time token (valid for 15 minutes) to sign in to Kipivo:</p><p><code>${rawToken}</code></p><p><a href="${signInLink}">Sign in to Kipivo</a></p>`,
    });

    return {
      ok: true,
      data: {
        ok: true,
        expiresAt: new Date(expiresAtMs).toISOString(),
        ...(this.#allowDevTokenPreview ? { devToken: rawToken } : {}),
      },
    };
  }

  async verifyMagicLink(token: string): Promise<ServiceResult<IssuedSession>> {
    const tokenHash = sha256Hex(token);
    const record = this.#magicLinks.get(tokenHash);
    if (!record || record.used || record.expiresAtMs < this.#nowMs()) {
      return {
        ok: false,
        status: 401,
        code: "INVALID_MAGIC_LINK",
        message: "Magic link is invalid or expired",
      };
    }
    record.used = true;
    this.#magicLinks.delete(tokenHash);

    let user = await this.#store.findUserByEmail(record.email);
    if (!user) {
      user = {
        id: generateEntityId("usr"),
        email: record.email,
        name: record.name ?? record.email.split("@")[0] ?? "Kipivo User",
        emailVerified: true,
        createdAt: new Date(this.#nowMs()).toISOString(),
        passwordHash: hashPassword(generateOpaqueToken(24)),
      };
      await this.#store.createUser(user);
    } else if (!user.emailVerified) {
      await this.#store.markUserEmailVerified(user.id);
      user = { ...user, emailVerified: true };
    }

    const issued = await this.#issueSession(user);
    return { ok: true, data: issued };
  }

  async requestPasswordReset(
    email: string,
  ): Promise<ServiceResult<{ ok: true; expiresAt: string; devToken?: string }>> {
    if (!this.#emailDelivery) {
      return {
        ok: false,
        status: 503,
        code: "EMAIL_DELIVERY_UNAVAILABLE",
        message: "Password reset is disabled because email delivery is not configured",
      };
    }

    const normalized = email.trim().toLowerCase();
    const expiresAtMs = this.#nowMs() + ONE_TIME_TOKEN_TTL_MS;
    const user = await this.#store.findUserByEmail(normalized);
    if (!user) {
      // Do not reveal account existence in non-dev mode
      return { ok: true, data: { ok: true, expiresAt: new Date(expiresAtMs).toISOString() } };
    }

    const rawToken = generateOpaqueToken(24);
    this.#passwordResets.set(sha256Hex(rawToken), {
      email: normalized,
      expiresAtMs,
      used: false,
    });

    const resetLink = `${this.#appWebOrigin}/reset-password?token=${encodeURIComponent(rawToken)}`;
    await this.#emailDelivery.send({
      to: normalized,
      subject: "Reset your Kipivo password",
      text: `Reset your Kipivo password within 15 minutes: ${resetLink}`,
      html: `<p>Reset your Kipivo password within 15 minutes:</p><p><a href="${resetLink}">${resetLink}</a></p>`,
    });

    return {
      ok: true,
      data: {
        ok: true,
        expiresAt: new Date(expiresAtMs).toISOString(),
        ...(this.#allowDevTokenPreview ? { devToken: rawToken } : {}),
      },
    };
  }

  async confirmPasswordReset(input: {
    token: string;
    newPassword: string;
  }): Promise<ServiceResult<{ ok: true }>> {
    const tokenHash = sha256Hex(input.token);
    const record = this.#passwordResets.get(tokenHash);
    if (!record || record.used || record.expiresAtMs < this.#nowMs()) {
      return {
        ok: false,
        status: 401,
        code: "INVALID_RESET_TOKEN",
        message: "Password reset token is invalid or expired",
      };
    }
    record.used = true;
    this.#passwordResets.delete(tokenHash);

    const user = await this.#store.findUserByEmail(record.email);
    if (!user) {
      return {
        ok: false,
        status: 404,
        code: "USER_NOT_FOUND",
        message: "User not found",
      };
    }

    await this.#store.updateUserPasswordHash(user.id, hashPassword(input.newPassword));
    return { ok: true, data: { ok: true } };
  }

  async startOAuth(input: {
    provider: OAuthProvider;
    redirectTo: string;
    callbackBaseUrl: string;
  }): Promise<
    ServiceResult<{
      authorizationUrl: string;
      state: string;
      mode: "provider" | "dev_preview";
    }>
  > {
    const config = this.#oauthConfigs[input.provider];
    const hasProviderConfig = Boolean(config?.clientId && config.clientSecret);
    if (!hasProviderConfig && !this.#allowDevTokenPreview) {
      return {
        ok: false,
        status: 503,
        code: "OAUTH_NOT_CONFIGURED",
        message: `OAuth provider "${input.provider}" is not configured`,
      };
    }

    const state = generateOpaqueToken(16);
    const callbackUrl = `${input.callbackBaseUrl.replace(/\/+$/, "")}/api/auth/oauth/${input.provider}/callback`;
    const expiresAt = new Date(this.#nowMs() + ONE_TIME_TOKEN_TTL_MS).toISOString();
    await this.#store.createOAuthState({
      state,
      provider: input.provider,
      redirectTo: input.redirectTo,
      callbackUrl,
      expiresAt,
      consumedAt: null,
    });

    if (config?.clientId && config.clientSecret) {
      const authBase =
        input.provider === "github"
          ? "https://github.com/login/oauth/authorize"
          : "https://accounts.google.com/o/oauth2/v2/auth";
      const url = new URL(authBase);
      url.searchParams.set("client_id", config.clientId);
      url.searchParams.set("redirect_uri", callbackUrl);
      url.searchParams.set("response_type", "code");
      url.searchParams.set("state", state);
      url.searchParams.set(
        "scope",
        input.provider === "github" ? "read:user user:email" : "openid email profile",
      );
      return { ok: true, data: { authorizationUrl: url.toString(), state, mode: "provider" } };
    }

    const previewUrl = new URL(callbackUrl);
    previewUrl.searchParams.set("state", state);
    previewUrl.searchParams.set("code", `dev_${input.provider}_code`);
    previewUrl.searchParams.set("email", `${input.provider}.dev@kipivo.dev`);
    previewUrl.searchParams.set(
      "name",
      input.provider === "github" ? "GitHub Developer" : "Google Developer",
    );
    return {
      ok: true,
      data: { authorizationUrl: previewUrl.toString(), state, mode: "dev_preview" },
    };
  }

  async completeOAuthCallback(input: {
    provider: OAuthProvider;
    state: string;
    code: string;
    email?: string;
    name?: string;
  }): Promise<ServiceResult<{ issued: IssuedSession; redirectTo: string }>> {
    const nowIso = new Date(this.#nowMs()).toISOString();
    const stateRecord = await this.#store.consumeOAuthState(input.state, input.provider, nowIso);
    if (!stateRecord) {
      return {
        ok: false,
        status: 401,
        code: "INVALID_OAUTH_STATE",
        message: "OAuth state is invalid, expired, or already used",
      };
    }

    if (!input.code) {
      return {
        ok: false,
        status: 400,
        code: "MISSING_OAUTH_CODE",
        message: "Missing authorization code",
      };
    }

    let rawEmail = "";
    let rawName = "";
    let providerAccountId = "";

    const config = this.#oauthConfigs[input.provider];
    if (config?.clientId && config.clientSecret) {
      const exchanged = await this.#exchangeProviderCode({
        provider: input.provider,
        clientId: config.clientId,
        clientSecret: config.clientSecret,
        code: input.code,
        redirectUri: stateRecord.callbackUrl,
      });
      if (!exchanged.ok) {
        return exchanged;
      }
      rawEmail = exchanged.data.email;
      rawName = exchanged.data.name;
      providerAccountId = exchanged.data.providerAccountId;
    } else if (this.#allowDevTokenPreview) {
      rawEmail = (input.email?.trim() || `${input.provider}.dev@kipivo.dev`).toLowerCase();
      rawName =
        input.name?.trim() ||
        (input.provider === "github" ? "GitHub Developer" : "Google Developer");
      providerAccountId = `dev:${input.provider}:${rawEmail}`;
    } else {
      return {
        ok: false,
        status: 503,
        code: "OAUTH_NOT_CONFIGURED",
        message: `OAuth provider "${input.provider}" is not configured`,
      };
    }

    const email = rawEmail.toLowerCase();
    const displayName = rawName || (input.provider === "github" ? "GitHub User" : "Google User");

    let user = await this.#store.findUserByOAuthAccount(input.provider, providerAccountId);
    if (!user) {
      user = await this.#store.findUserByEmail(email);
      if (!user) {
        user = {
          id: generateEntityId("usr"),
          email,
          name: displayName,
          emailVerified: true,
          createdAt: nowIso,
          passwordHash: hashPassword(generateOpaqueToken(24)),
        };
        await this.#store.createUser(user);
      } else if (!user.emailVerified) {
        await this.#store.markUserEmailVerified(user.id);
        user = { ...user, emailVerified: true };
      }
      await this.#store.linkOAuthAccount({
        id: generateEntityId("oa"),
        userId: user.id,
        provider: input.provider,
        providerAccountId,
        email,
        createdAt: nowIso,
      });
    }

    const issued = await this.#issueSession(user);
    return {
      ok: true,
      data: {
        issued,
        redirectTo: stateRecord.redirectTo,
      },
    };
  }

  async #exchangeProviderCode(input: {
    provider: OAuthProvider;
    clientId: string;
    clientSecret: string;
    code: string;
    redirectUri: string;
  }): Promise<ServiceResult<{ providerAccountId: string; email: string; name: string }>> {
    if (input.provider === "github") {
      const tokenRes = await this.#fetchImpl("https://github.com/login/oauth/access_token", {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          client_id: input.clientId,
          client_secret: input.clientSecret,
          code: input.code,
          redirect_uri: input.redirectUri,
        }),
      });
      if (!tokenRes.ok) {
        return {
          ok: false,
          status: 401,
          code: "OAUTH_EXCHANGE_FAILED",
          message: `GitHub token exchange failed (HTTP ${tokenRes.status})`,
        };
      }
      const tokenData = (await tokenRes.json()) as { access_token?: string };
      if (!tokenData.access_token) {
        return {
          ok: false,
          status: 401,
          code: "OAUTH_EXCHANGE_FAILED",
          message: "GitHub token exchange returned no access_token",
        };
      }
      const userRes = await this.#fetchImpl("https://api.github.com/user", {
        headers: {
          authorization: `Bearer ${tokenData.access_token}`,
          accept: "application/vnd.github+json",
          "user-agent": "kipivo-cloud-api",
        },
      });
      if (!userRes.ok) {
        return {
          ok: false,
          status: 401,
          code: "OAUTH_USERINFO_FAILED",
          message: `GitHub userinfo failed (HTTP ${userRes.status})`,
        };
      }
      const userJson = (await userRes.json()) as {
        id?: number | string;
        name?: string | null;
        login?: string;
      };
      if (userJson.id === undefined || userJson.id === null || String(userJson.id).trim() === "") {
        return {
          ok: false,
          status: 401,
          code: "OAUTH_IDENTITY_MISSING",
          message: "GitHub user profile did not include a stable account id",
        };
      }

      // Always verify email ownership via /user/emails and strictly require verified === true.
      const emailsRes = await this.#fetchImpl("https://api.github.com/user/emails", {
        headers: {
          authorization: `Bearer ${tokenData.access_token}`,
          accept: "application/vnd.github+json",
          "user-agent": "kipivo-cloud-api",
        },
      });
      if (!emailsRes.ok) {
        return {
          ok: false,
          status: 401,
          code: "OAUTH_USERINFO_FAILED",
          message: `GitHub verified emails lookup failed (HTTP ${emailsRes.status})`,
        };
      }
      const emails = (await emailsRes.json()) as Array<{
        email?: string;
        primary?: boolean;
        verified?: boolean;
      }>;
      const verifiedEmail =
        emails.find((e) => e.primary === true && e.verified === true && Boolean(e.email))?.email ??
        emails.find((e) => e.verified === true && Boolean(e.email))?.email ??
        "";

      if (!verifiedEmail) {
        return {
          ok: false,
          status: 403,
          code: "OAUTH_EMAIL_UNVERIFIED",
          message: "GitHub account must have a verified email address",
        };
      }
      return {
        ok: true,
        data: {
          providerAccountId: String(userJson.id),
          email: verifiedEmail.trim().toLowerCase(),
          name: userJson.name || userJson.login || verifiedEmail.split("@")[0] || "GitHub User",
        },
      };
    }

    const form = new URLSearchParams({
      client_id: input.clientId,
      client_secret: input.clientSecret,
      code: input.code,
      redirect_uri: input.redirectUri,
      grant_type: "authorization_code",
    });
    const tokenRes = await this.#fetchImpl("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    });
    if (!tokenRes.ok) {
      return {
        ok: false,
        status: 401,
        code: "OAUTH_EXCHANGE_FAILED",
        message: `Google token exchange failed (HTTP ${tokenRes.status})`,
      };
    }
    const tokenData = (await tokenRes.json()) as { access_token?: string };
    if (!tokenData.access_token) {
      return {
        ok: false,
        status: 401,
        code: "OAUTH_EXCHANGE_FAILED",
        message: "Google token exchange returned no access_token",
      };
    }
    const infoRes = await this.#fetchImpl("https://openidconnect.googleapis.com/v1/userinfo", {
      headers: { authorization: `Bearer ${tokenData.access_token}` },
    });
    if (!infoRes.ok) {
      return {
        ok: false,
        status: 401,
        code: "OAUTH_USERINFO_FAILED",
        message: `Google userinfo failed (HTTP ${infoRes.status})`,
      };
    }
    const info = (await infoRes.json()) as {
      sub?: string;
      email?: string;
      email_verified?: boolean;
      name?: string;
    };
    if (!info.sub?.trim()) {
      return {
        ok: false,
        status: 401,
        code: "OAUTH_IDENTITY_MISSING",
        message: "Google userinfo did not include a stable subject (sub)",
      };
    }
    if (!info.email || info.email_verified !== true) {
      return {
        ok: false,
        status: 403,
        code: "OAUTH_EMAIL_UNVERIFIED",
        message: "Google account must have a verified email address",
      };
    }
    return {
      ok: true,
      data: {
        providerAccountId: info.sub.trim(),
        email: info.email.trim().toLowerCase(),
        name: info.name || info.email.split("@")[0] || "Google User",
      },
    };
  }

  async #issueSession(user: StoredUserRecord): Promise<IssuedSession> {
    const rawToken = generateOpaqueToken(32);
    const expiresAt = new Date(this.#nowMs() + SESSION_TTL_MS).toISOString();
    const sessionId = generateEntityId("sess");

    await this.#store.createSession({
      sessionId,
      userId: user.id,
      tokenHash: sha256Hex(rawToken),
      expiresAt,
    });

    return {
      rawToken,
      session: {
        sessionId,
        user: stripPassword(user),
        expiresAt,
      },
    };
  }
}

function stripPassword(user: StoredUserRecord): AuthUser {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    emailVerified: user.emailVerified,
    createdAt: user.createdAt,
  };
}
