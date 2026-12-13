import { createAuthMiddleware } from "better-auth/api";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { memoryAdapter } from "better-auth/adapters/memory";
import { bearer } from "better-auth/plugins/bearer";
import { magicLink } from "better-auth/plugins/magic-link";
import {
  computeS256Challenge,
  NativeAuthExchangeInputSchema,
  toBase64Url,
  type AuthSession,
  type NativeAuthExchangeInput,
  type OAuthProvider,
} from "../shared/index.js";

export interface BetterAuthOAuthProviderConfig {
  clientId: string;
  clientSecret: string;
}

export interface CreateKipivoAuthOptions {
  /** Base URL of the API server (e.g. https://api.kipivo.com or http://localhost:3001). */
  baseURL: string;
  /** Signing secret for Better Auth sessions and state tokens (min 32 chars in production). */
  secret: string;
  /** Trusted browser/Tauri origins allowed for CSRF & CORS checks. */
  trustedOrigins?: string[];
  /** Whether to mark session cookies with the Secure attribute. */
  useSecureCookies?: boolean;
  /** Optional Drizzle PostgreSQL database + Better Auth schema tables (`user`, `session`, `account`, `verification`). */
  drizzle?: {
    db: object;
    schema: Record<string, unknown>;
  };
  /** Optional in-memory store backing object for zero-DB tests. */
  memoryDb?: Record<string, unknown[]>;
  /** Configured OAuth providers (GitHub / Google). */
  socialProviders?: Partial<Record<OAuthProvider, BetterAuthOAuthProviderConfig>>;
  /** Callback invoked when Better Auth sends a Magic Link. */
  onSendMagicLink?: (payload: { email: string; url: string; token: string }) => Promise<void>;
  /** Callback invoked when Better Auth sends a Password Reset email. */
  onSendResetPassword?: (payload: {
    user: { id: string; email: string; name: string };
    url: string;
    token: string;
  }) => Promise<void>;
}

export function createKipivoAuth(options: CreateKipivoAuthOptions) {
  const database = options.drizzle
    ? drizzleAdapter(options.drizzle.db, {
        provider: "pg",
        schema: options.drizzle.schema,
      })
    : memoryAdapter(
        options.memoryDb ?? {
          user: [],
          session: [],
          account: [],
          verification: [],
        },
      );

  const socialProviders: {
    github?: { clientId: string; clientSecret: string };
    google?: { clientId: string; clientSecret: string };
  } = {};
  if (options.socialProviders?.github) {
    socialProviders.github = {
      clientId: options.socialProviders.github.clientId,
      clientSecret: options.socialProviders.github.clientSecret,
    };
  }
  if (options.socialProviders?.google) {
    socialProviders.google = {
      clientId: options.socialProviders.google.clientId,
      clientSecret: options.socialProviders.google.clientSecret,
    };
  }

  return betterAuth({
    baseURL: options.baseURL,
    basePath: "/api/auth",
    secret: options.secret,
    database,
    trustedOrigins: options.trustedOrigins ?? [],
    account: { storeStateStrategy: "database", accountLinking: { disableImplicitLinking: true } },
    // Better Auth 1.7 validates the signed state cookie before requesting deletion.
    // Scope this override to the callback request. A duplicate cannot reach token exchange.
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== "/callback/:id" || !options.drizzle) return;
        const adapter = ctx.context.internalAdapter;
        return {
          context: {
            context: {
              internalAdapter: {
                async deleteVerificationByIdentifier(identifier: string) {
                  if (identifier.startsWith("auth-state:")) {
                    const entry = await adapter.findVerificationValue(identifier);
                    if (!entry || entry.expiresAt.getTime() <= Date.now())
                      throw new Error("OAuth state expired");
                    const digest = createHash("sha256").update(identifier).digest("hex");
                    const won = await adapter.reserveVerificationValue({
                      identifier: "oauth-used:" + digest,
                      value: "used",
                      expiresAt: entry.expiresAt,
                    });
                    if (!won) throw new Error("OAuth state consumed");
                  }
                  await adapter.deleteVerificationByIdentifier(identifier);
                },
              },
            },
          },
        };
      }),
    },
    databaseHooks: {
      user: {
        create: {
          async before(user, ctx) {
            if (ctx?.path === "/callback/:id" && user.emailVerified !== true) return false;
          },
        },
      },
    },
    logger: { disabled: true },
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 10,
      maxPasswordLength: 128,
      async sendResetPassword(data) {
        if (!options.onSendResetPassword) {
          throw new Error("EMAIL_DELIVERY_UNAVAILABLE");
        }
        await options.onSendResetPassword({
          user: {
            id: data.user.id,
            email: data.user.email,
            name: data.user.name,
          },
          url: data.url,
          token: data.token,
        });
      },
    },
    ...(Object.keys(socialProviders).length > 0 ? { socialProviders } : {}),
    session: {
      expiresIn: 60 * 60 * 24 * 7, // 7 days
      updateAge: 60 * 60 * 24, // refresh daily
    },
    advanced: {
      useSecureCookies: options.useSecureCookies ?? false,
    },
    plugins: [
      bearer(),
      magicLink({
        expiresIn: 60 * 15, // 15 minutes
        async sendMagicLink(data) {
          if (!options.onSendMagicLink) {
            throw new Error("EMAIL_DELIVERY_UNAVAILABLE");
          }
          await options.onSendMagicLink({
            email: data.email,
            url: data.url,
            token: data.token,
          });
        },
      }),
    ],
  });
}

export type KipivoBetterAuth = ReturnType<typeof createKipivoAuth>;

export function toKipivoAuthSession(
  raw: {
    session: { id: string; expiresAt: Date | string };
    user: {
      id: string;
      email: string;
      name: string;
      emailVerified: boolean;
      createdAt: Date | string;
    };
  } | null,
): AuthSession | null {
  if (!raw) return null;
  return {
    sessionId: raw.session.id,
    expiresAt:
      raw.session.expiresAt instanceof Date
        ? raw.session.expiresAt.toISOString()
        : String(raw.session.expiresAt),
    user: {
      id: raw.user.id,
      email: raw.user.email,
      name: raw.user.name,
      emailVerified: Boolean(raw.user.emailVerified),
      createdAt:
        raw.user.createdAt instanceof Date
          ? raw.user.createdAt.toISOString()
          : String(raw.user.createdAt),
    },
  };
}

export interface IssuedNativeAuthCode {
  code: string;
  userId: string;
  surface: "desktop" | "mobile" | "cli";
  codeChallenge: string;
  redirectUri: string;
  expiresAtMs: number;
}

export interface NativeCodeRequest {
  userId: string;
  surface: "desktop" | "mobile" | "cli";
  codeChallenge: string;
  redirectUri: string;
  ttlMs?: number;
}
export interface NativeAuthCodeStore {
  issue(input: NativeCodeRequest): Promise<IssuedNativeAuthCode>;
  consume(
    input: NativeAuthExchangeInput,
  ): Promise<{ ok: true; userId: string } | { ok: false; code: string; message: string }>;
}

export async function verifyPkceS256(
  codeVerifier: string,
  expectedCodeChallenge: string,
): Promise<boolean> {
  const actual = await computeS256Challenge(codeVerifier);
  const a = Buffer.from(actual, "utf8");
  const b = Buffer.from(expectedCodeChallenge, "utf8");
  if (a.byteLength !== b.byteLength) return false;
  return timingSafeEqual(a, b);
}

export function createNativeCode(input: NativeCodeRequest, now: number): IssuedNativeAuthCode {
  const code = toBase64Url(randomBytes(24));
  return {
    code,
    userId: input.userId,
    surface: input.surface,
    codeChallenge: input.codeChallenge,
    redirectUri: input.redirectUri,
    expiresAtMs: now + (input.ttlMs ?? 5 * 60_000),
  };
}
/** Call only after claiming this code atomically. A failed exchange also consumes the code. */
export async function validateClaimedNativeCode(
  input: NativeAuthExchangeInput,
  record:
    | {
        userId: string;
        surface: string;
        redirectUri: string;
        codeChallenge: string;
        expiresAtMs: number;
      }
    | undefined,
  now: number,
): ReturnType<NativeAuthCodeStore["consume"]> {
  if (!record) {
    return {
      ok: false,
      code: "INVALID_CODE",
      message: "Authorization code not found or already used",
    };
  }
  if (record.expiresAtMs < now) {
    return { ok: false, code: "CODE_EXPIRED", message: "Authorization code has expired" };
  }
  if (record.surface !== input.surface || record.redirectUri !== input.redirectUri) {
    return {
      ok: false,
      code: "REDIRECT_MISMATCH",
      message: "Client surface or redirectUri mismatch",
    };
  }
  const pkceValid = await verifyPkceS256(input.codeVerifier, record.codeChallenge);
  if (!pkceValid) {
    return {
      ok: false,
      code: "PKCE_MISMATCH",
      message: "PKCE code_verifier verification failed",
    };
  }

  return { ok: true, userId: record.userId };
}
export class InMemoryNativeAuthCodeStore implements NativeAuthCodeStore {
  readonly #codes = new Map<string, IssuedNativeAuthCode>();
  readonly #nowMs: () => number;

  constructor(nowMs: () => number = () => Date.now()) {
    this.#nowMs = nowMs;
  }

  async issue(input: NativeCodeRequest) {
    const record = createNativeCode(input, this.#nowMs());
    this.#codes.set(record.code, record);
    return record;
  }
  async consume(
    rawInput: NativeAuthExchangeInput,
  ): Promise<{ ok: true; userId: string } | { ok: false; code: string; message: string }> {
    const input = NativeAuthExchangeInputSchema.parse(rawInput);
    const record = this.#codes.get(input.code);
    // Single-use: always delete on first consumption attempt
    this.#codes.delete(input.code);
    return validateClaimedNativeCode(input, record, this.#nowMs());
  }
}
