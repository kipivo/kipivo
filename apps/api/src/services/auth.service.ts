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
  expiresAtMs: number;
}

export interface OAuthProviderConfig {
  clientId?: string;
  clientSecret?: string;
}

export type ServiceResult<T> =
  | { ok: true; data: T }
  | { ok: false; status: 400 | 401 | 404 | 409; code: string; message: string };

export class AuthService {
  readonly #store: CloudApiStore;
  readonly #authCodes: NativeAuthCodeStore;
  readonly #nowMs: () => number;
  readonly #allowDevTokenPreview: boolean;
  readonly #oauthConfigs: Partial<Record<OAuthProvider, OAuthProviderConfig>>;
  readonly #magicLinks = new Map<string, OneTimeTokenRecord>();
  readonly #passwordResets = new Map<string, OneTimeTokenRecord>();
  readonly #oauthStates = new Map<string, OAuthStateRecord>();

  constructor(deps: {
    store: CloudApiStore;
    authCodes: NativeAuthCodeStore;
    nowMs: () => number;
    allowDevTokenPreview?: boolean;
    oauthConfigs?: Partial<Record<OAuthProvider, OAuthProviderConfig>>;
  }) {
    this.#store = deps.store;
    this.#authCodes = deps.authCodes;
    this.#nowMs = deps.nowMs;
    this.#allowDevTokenPreview = deps.allowDevTokenPreview ?? true;
    this.#oauthConfigs = deps.oauthConfigs ?? {};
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
  }): Promise<{ ok: true; expiresAt: string; devToken?: string }> {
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
    return {
      ok: true,
      expiresAt: new Date(expiresAtMs).toISOString(),
      ...(this.#allowDevTokenPreview ? { devToken: rawToken } : {}),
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
  ): Promise<{ ok: true; expiresAt: string; devToken?: string }> {
    const normalized = email.trim().toLowerCase();
    const expiresAtMs = this.#nowMs() + ONE_TIME_TOKEN_TTL_MS;
    const user = await this.#store.findUserByEmail(normalized);
    if (!user) {
      // Do not reveal account existence in non-dev mode
      return { ok: true, expiresAt: new Date(expiresAtMs).toISOString() };
    }

    const rawToken = generateOpaqueToken(24);
    this.#passwordResets.set(sha256Hex(rawToken), {
      email: normalized,
      expiresAtMs,
      used: false,
    });

    return {
      ok: true,
      expiresAt: new Date(expiresAtMs).toISOString(),
      ...(this.#allowDevTokenPreview ? { devToken: rawToken } : {}),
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

  startOAuth(input: { provider: OAuthProvider; redirectTo: string; callbackBaseUrl: string }): {
    authorizationUrl: string;
    state: string;
    mode: "provider" | "dev_preview";
  } {
    const state = generateOpaqueToken(16);
    this.#oauthStates.set(state, {
      provider: input.provider,
      redirectTo: input.redirectTo,
      expiresAtMs: this.#nowMs() + ONE_TIME_TOKEN_TTL_MS,
    });

    const config = this.#oauthConfigs[input.provider];
    const callbackUrl = `${input.callbackBaseUrl.replace(/\/+$/, "")}/api/auth/oauth/${input.provider}/callback`;
    if (config?.clientId) {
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
      return { authorizationUrl: url.toString(), state, mode: "provider" };
    }

    const previewUrl = new URL(callbackUrl);
    previewUrl.searchParams.set("state", state);
    previewUrl.searchParams.set("code", `dev_${input.provider}_code`);
    previewUrl.searchParams.set("email", `${input.provider}.dev@kipivo.dev`);
    previewUrl.searchParams.set(
      "name",
      input.provider === "github" ? "GitHub Developer" : "Google Developer",
    );
    return { authorizationUrl: previewUrl.toString(), state, mode: "dev_preview" };
  }

  async completeOAuthCallback(input: {
    provider: OAuthProvider;
    state: string;
    code: string;
    email?: string;
    name?: string;
  }): Promise<ServiceResult<{ issued: IssuedSession; redirectTo: string }>> {
    const stateRecord = this.#oauthStates.get(input.state);
    if (
      !stateRecord ||
      stateRecord.provider !== input.provider ||
      stateRecord.expiresAtMs < this.#nowMs()
    ) {
      return {
        ok: false,
        status: 401,
        code: "INVALID_OAUTH_STATE",
        message: "OAuth state is invalid or expired",
      };
    }
    this.#oauthStates.delete(input.state);

    if (!input.code) {
      return {
        ok: false,
        status: 400,
        code: "MISSING_OAUTH_CODE",
        message: "Missing authorization code",
      };
    }

    const email = (input.email?.trim() || `${input.provider}.user@kipivo.dev`).toLowerCase();
    const displayName =
      input.name?.trim() || (input.provider === "github" ? "GitHub User" : "Google User");

    let user = await this.#store.findUserByEmail(email);
    if (!user) {
      user = {
        id: generateEntityId("usr"),
        email,
        name: displayName,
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
    return {
      ok: true,
      data: {
        issued,
        redirectTo: stateRecord.redirectTo,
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
