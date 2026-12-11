import type {
  AuthSession,
  AuthUser,
  EmailSignInInput,
  EmailSignUpInput,
  NativeAuthExchangeInput,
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

export type ServiceResult<T> =
  | { ok: true; data: T }
  | { ok: false; status: 400 | 401 | 404 | 409; code: string; message: string };

export class AuthService {
  readonly #store: CloudApiStore;
  readonly #authCodes: NativeAuthCodeStore;
  readonly #nowMs: () => number;

  constructor(deps: { store: CloudApiStore; authCodes: NativeAuthCodeStore; nowMs: () => number }) {
    this.#store = deps.store;
    this.#authCodes = deps.authCodes;
    this.#nowMs = deps.nowMs;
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
