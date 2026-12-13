import type {
  AuthSession,
  AuthUser,
  EmailSignInInput,
  EmailSignUpInput,
  NativeAuthExchangeInput,
  OAuthProvider,
} from "@kipivo/auth";
import {
  createKipivoAuth,
  toKipivoAuthSession,
  type BetterAuthOAuthProviderConfig,
  type KipivoBetterAuth,
  type NativeAuthCodeStore,
} from "@kipivo/auth/server";
import { betterAuthSchema, type CloudDatabase } from "@kipivo/db";
import { APIError } from "better-auth";
import { serializeSignedCookie } from "better-call";
import { DevOutboxEmailDelivery, type EmailDeliveryPort } from "../lib/email.js";
import { sha256Hex } from "../lib/crypto.js";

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
  setCookies: string[];
}

export interface NativeCodeIssueInput {
  userId: string;
  surface: "desktop" | "mobile" | "cli";
  codeChallenge: string;
  redirectUri: string;
}

export interface OAuthProviderConfig {
  clientId?: string;
  clientSecret?: string;
}

export type ServiceResult<T> =
  | { ok: true; data: T }
  | { ok: false; status: 400 | 401 | 403 | 404 | 409 | 503; code: string; message: string };

interface InternalBetterAuthAdapter {
  createSession(
    userId: string,
    dontRememberMe?: boolean,
  ): Promise<{ id: string; token: string; expiresAt: Date; userId: string }>;
  findUserById(userId: string): Promise<{
    id: string;
    email: string;
    name: string;
    emailVerified: boolean;
    createdAt: Date;
  } | null>;
  findUserByEmail(email: string): Promise<{
    user: {
      id: string;
      email: string;
      name: string;
      emailVerified: boolean;
      createdAt: Date;
    };
  } | null>;
  createUser(user: { email: string; name: string; emailVerified: boolean }): Promise<{
    id: string;
    email: string;
    name: string;
    emailVerified: boolean;
    createdAt: Date;
  }>;
}

function normalizeStatus(code: number): 400 | 401 | 403 | 404 | 409 | 503 {
  if (code === 401 || code === 403 || code === 404 || code === 409 || code === 503) {
    return code;
  }
  if (code === 422) return 409;
  return 400;
}

function mapBetterAuthError(
  err: unknown,
  fallback: { status: 400 | 401 | 403 | 404 | 409 | 503; code: string; message: string },
): { ok: false; status: 400 | 401 | 403 | 404 | 409 | 503; code: string; message: string } {
  if (err instanceof APIError) {
    const body = err.body as { code?: string; message?: string } | undefined;
    const rawCode = body?.code ?? fallback.code;
    const rawMsg = body?.message ?? err.message ?? fallback.message;
    if (rawCode === "USER_ALREADY_EXISTS" || rawCode === "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL") {
      return { ok: false, status: 409, code: "EMAIL_EXISTS", message: rawMsg };
    }
    if (rawCode === "INVALID_EMAIL_OR_PASSWORD") {
      return { ok: false, status: 401, code: "INVALID_CREDENTIALS", message: rawMsg };
    }
    return {
      ok: false,
      status: normalizeStatus(err.statusCode),
      code: rawCode,
      message: rawMsg,
    };
  }
  return { ok: false, ...fallback };
}

function extractSetCookies(headers: Headers | undefined): string[] {
  if (!headers) return [];
  if (typeof headers.getSetCookie === "function") {
    return headers.getSetCookie();
  }
  const single = headers.get("set-cookie");
  return single ? [single] : [];
}

/**
 * Kipivo Cloud Auth Service powered by Better Auth (`user`, `session`, `account`, `verification`).
 */
export class AuthService {
  readonly #auth: KipivoBetterAuth;
  readonly #authCodes: NativeAuthCodeStore;
  readonly #nowMs: () => number;
  readonly #allowDevTokenPreview: boolean;
  readonly #oauthConfigs: Partial<Record<OAuthProvider, BetterAuthOAuthProviderConfig>>;
  readonly #emailDelivery: EmailDeliveryPort | null;
  readonly #appWebOrigin: string;
  readonly #oauthOrigins: ReadonlySet<string>;
  readonly #lastDevMagicTokens = new Map<string, string>();
  readonly #lastDevResetTokens = new Map<string, string>();
  readonly #devOAuthStates = new Map<
    string,
    { provider: OAuthProvider; redirectTo: string; expiresAtMs: number }
  >();

  constructor(deps: {
    authCodes: NativeAuthCodeStore;
    nowMs: () => number;
    db?: CloudDatabase;
    baseURL?: string;
    secret?: string;
    trustedOrigins?: string[];
    cookieSecure?: boolean;
    allowDevTokenPreview?: boolean;
    oauthConfigs?: Partial<Record<OAuthProvider, OAuthProviderConfig>>;
    emailDelivery?: EmailDeliveryPort | null;
    appWebOrigin?: string;
  }) {
    this.#authCodes = deps.authCodes;
    this.#nowMs = deps.nowMs;
    this.#allowDevTokenPreview = deps.allowDevTokenPreview ?? false;
    this.#appWebOrigin = (deps.appWebOrigin ?? "https://kipivo.com").replace(/\/+$/, "");
    this.#emailDelivery =
      deps.emailDelivery !== undefined
        ? deps.emailDelivery
        : this.#allowDevTokenPreview
          ? new DevOutboxEmailDelivery()
          : null;

    const socialProviders: Partial<Record<OAuthProvider, BetterAuthOAuthProviderConfig>> = {};
    if (deps.oauthConfigs?.github?.clientId && deps.oauthConfigs.github.clientSecret) {
      socialProviders.github = {
        clientId: deps.oauthConfigs.github.clientId,
        clientSecret: deps.oauthConfigs.github.clientSecret,
      };
    }
    if (deps.oauthConfigs?.google?.clientId && deps.oauthConfigs.google.clientSecret) {
      socialProviders.google = {
        clientId: deps.oauthConfigs.google.clientId,
        clientSecret: deps.oauthConfigs.google.clientSecret,
      };
    }
    this.#oauthConfigs = socialProviders;

    const baseURL = (deps.baseURL ?? "http://cloud.local").replace(/\/+$/, "");
    this.#oauthOrigins = new Set([baseURL, this.#appWebOrigin, ...(deps.trustedOrigins ?? [])]);
    const trustedOrigins = Array.from(
      new Set([
        ...(deps.trustedOrigins ?? []),
        this.#appWebOrigin,
        baseURL,
        "http://cloud.local",
        "https://api.kipivo.com",
        "https://api.next.kipivo.com",
        "https://kipivo.com",
        "https://next.kipivo.com",
      ]),
    );

    this.#auth = createKipivoAuth({
      baseURL,
      secret: deps.secret ?? "kipivo-test-better-auth-secret-minimum-32-chars",
      trustedOrigins,
      useSecureCookies: deps.cookieSecure ?? false,
      ...(deps.db
        ? {
            drizzle: {
              db: deps.db,
              schema: betterAuthSchema,
            },
          }
        : {}),
      socialProviders,
      onSendMagicLink: async ({ email, token }) => {
        if (!this.#emailDelivery) {
          throw new Error("EMAIL_DELIVERY_UNAVAILABLE");
        }
        const normalized = email.trim().toLowerCase();
        if (this.#allowDevTokenPreview) {
          this.#lastDevMagicTokens.set(normalized, token);
        }
        const signInLink = `${this.#appWebOrigin}/sign-in?magic_token=${encodeURIComponent(token)}`;
        await this.#emailDelivery.send({
          to: normalized,
          subject: "Your Kipivo one-time sign-in link",
          text: `Use this one-time token (valid for 15 minutes) to sign in to Kipivo: ${token}\nOr open: ${signInLink}`,
          html: `<p>Use this one-time token (valid for 15 minutes) to sign in to Kipivo:</p><p><code>${token}</code></p><p><a href="${signInLink}">Sign in to Kipivo</a></p>`,
        });
      },
      onSendResetPassword: async ({ user, token }) => {
        if (!this.#emailDelivery) {
          throw new Error("EMAIL_DELIVERY_UNAVAILABLE");
        }
        const normalized = user.email.trim().toLowerCase();
        if (this.#allowDevTokenPreview) {
          this.#lastDevResetTokens.set(normalized, token);
        }
        const resetLink = `${this.#appWebOrigin}/reset-password?token=${encodeURIComponent(token)}`;
        await this.#emailDelivery.send({
          to: normalized,
          subject: "Reset your Kipivo password",
          text: `Reset your Kipivo password within 15 minutes: ${resetLink}`,
          html: `<p>Reset your Kipivo password within 15 minutes:</p><p><a href="${resetLink}">${resetLink}</a></p>`,
        });
      },
    });
  }

  get betterAuth(): KipivoBetterAuth {
    return this.#auth;
  }

  async handleBetterAuthRequest(req: Request): Promise<Response> {
    return this.#auth.handler(req);
  }

  async signUpWithEmail(input: EmailSignUpInput): Promise<ServiceResult<IssuedSession>> {
    try {
      const { response, headers } = await this.#auth.api.signUpEmail({
        body: {
          email: input.email.trim().toLowerCase(),
          password: input.password,
          name: input.name,
        },
        returnHeaders: true,
      });
      const rawToken = headers.get("set-auth-token") ?? response.token ?? "";
      const session = await this.#loadSessionByBearerToken(rawToken, response.user);
      return {
        ok: true,
        data: {
          rawToken,
          session,
          setCookies: extractSetCookies(headers),
        },
      };
    } catch (err) {
      return mapBetterAuthError(err, {
        status: 400,
        code: "SIGN_UP_FAILED",
        message: "Failed to create account",
      });
    }
  }

  async signInWithEmail(input: EmailSignInInput): Promise<ServiceResult<IssuedSession>> {
    try {
      const { response, headers } = await this.#auth.api.signInEmail({
        body: {
          email: input.email.trim().toLowerCase(),
          password: input.password,
        },
        returnHeaders: true,
      });
      const rawToken = headers.get("set-auth-token") ?? response.token ?? "";
      const session = await this.#loadSessionByBearerToken(rawToken, response.user);
      return {
        ok: true,
        data: {
          rawToken,
          session,
          setCookies: extractSetCookies(headers),
        },
      };
    } catch (err) {
      return mapBetterAuthError(err, {
        status: 401,
        code: "INVALID_CREDENTIALS",
        message: "Invalid email or password",
      });
    }
  }

  async signOutFromRequest(req: Request): Promise<{ setCookies: string[] }> {
    try {
      const { headers } = await this.#auth.api.signOut({
        headers: req.headers,
        returnHeaders: true,
      });
      return { setCookies: extractSetCookies(headers) };
    } catch {
      return { setCookies: [] };
    }
  }

  async readSession(req: Request) {
    try {
      const { response, headers } = await this.#auth.api.getSession({
        headers: req.headers,
        returnHeaders: true,
      });
      const session = toKipivoAuthSession(response);
      return {
        resolved:
          session && response ? { session, tokenHash: sha256Hex(response.session.token) } : null,
        setCookies: extractSetCookies(headers),
      };
    } catch {
      // Deny this request without clearing a potentially valid browser session.
      return { resolved: null, setCookies: [] };
    }
  }
  async resolveSessionFromRequest(req: Request): Promise<ResolvedSession | null> {
    return (await this.readSession(req)).resolved;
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

    const internal = await this.#internalAdapter();
    const foundUser = await internal.findUserById(consumed.userId);
    if (!foundUser) {
      return {
        ok: false,
        status: 404,
        code: "USER_NOT_FOUND",
        message: "User not found",
      };
    }

    const createdSession = await internal.createSession(foundUser.id);
    const mapped = toKipivoAuthSession({ session: createdSession, user: foundUser });
    if (!mapped) {
      return {
        ok: false,
        status: 401,
        code: "SESSION_ISSUE_FAILED",
        message: "Failed to issue Better Auth session",
      };
    }

    return {
      ok: true,
      data: {
        accessToken: createdSession.token,
        expiresAt: mapped.expiresAt,
        user: mapped.user,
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

    const normalized = input.email.trim().toLowerCase();
    this.#lastDevMagicTokens.delete(normalized);
    try {
      await this.#auth.api.signInMagicLink({
        body: {
          email: normalized,
          ...(input.name ? { name: input.name } : {}),
          callbackURL: `${this.#appWebOrigin}/devices`,
        },
        headers: new Headers(),
      });
      const devToken = this.#allowDevTokenPreview
        ? this.#lastDevMagicTokens.get(normalized)
        : undefined;
      this.#lastDevMagicTokens.delete(normalized);

      return {
        ok: true,
        data: {
          ok: true,
          expiresAt: new Date(this.#nowMs() + ONE_TIME_TOKEN_TTL_MS).toISOString(),
          ...(devToken ? { devToken } : {}),
        },
      };
    } catch (err) {
      return mapBetterAuthError(err, {
        status: 400,
        code: "MAGIC_LINK_FAILED",
        message: "Failed to send magic link",
      });
    }
  }

  async verifyMagicLink(token: string): Promise<ServiceResult<IssuedSession>> {
    try {
      const { response, headers } = await this.#auth.api.magicLinkVerify({
        query: { token },
        headers: new Headers(),
        returnHeaders: true,
      });
      const rawToken = headers.get("set-auth-token") ?? response?.token ?? "";
      if (!rawToken || !response?.user) {
        return {
          ok: false,
          status: 401,
          code: "INVALID_MAGIC_LINK",
          message: "Magic link is invalid or expired",
        };
      }
      const session = await this.#loadSessionByBearerToken(rawToken, response.user);
      return {
        ok: true,
        data: {
          rawToken,
          session,
          setCookies: extractSetCookies(headers),
        },
      };
    } catch (err) {
      return mapBetterAuthError(err, {
        status: 401,
        code: "INVALID_MAGIC_LINK",
        message: "Magic link is invalid or expired",
      });
    }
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
    this.#lastDevResetTokens.delete(normalized);
    try {
      await this.#auth.api.requestPasswordReset({
        body: {
          email: normalized,
          redirectTo: `${this.#appWebOrigin}/reset-password`,
        },
      });
      const devToken = this.#allowDevTokenPreview
        ? this.#lastDevResetTokens.get(normalized)
        : undefined;
      this.#lastDevResetTokens.delete(normalized);

      return {
        ok: true,
        data: {
          ok: true,
          expiresAt: new Date(this.#nowMs() + ONE_TIME_TOKEN_TTL_MS).toISOString(),
          ...(devToken ? { devToken } : {}),
        },
      };
    } catch (err) {
      return mapBetterAuthError(err, {
        status: 400,
        code: "PASSWORD_RESET_FAILED",
        message: "Failed to request password reset",
      });
    }
  }

  async confirmPasswordReset(input: {
    token: string;
    newPassword: string;
  }): Promise<ServiceResult<{ ok: true }>> {
    try {
      await this.#auth.api.resetPassword({
        body: {
          token: input.token,
          newPassword: input.newPassword,
        },
      });
      return { ok: true, data: { ok: true } };
    } catch (err) {
      return mapBetterAuthError(err, {
        status: 401,
        code: "INVALID_RESET_TOKEN",
        message: "Password reset token is invalid or expired",
      });
    }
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
      setCookies: string[];
    }>
  > {
    const target = URL.parse(input.redirectTo);
    if (
      !target ||
      !["http:", "https:"].includes(target.protocol) ||
      target.username ||
      target.password ||
      !this.#oauthOrigins.has(target.origin) ||
      !this.#oauthOrigins.has(input.callbackBaseUrl)
    ) {
      return { ok: false, status: 400, code: "INVALID_INPUT", message: "Invalid OAuth redirect" };
    }
    const configured = this.#oauthConfigs[input.provider];
    if (configured) {
      try {
        const { response, headers } = await this.#auth.api.signInSocial({
          body: {
            provider: input.provider,
            callbackURL: input.redirectTo,
            disableRedirect: true,
          },
          headers: new Headers(),
          returnHeaders: true,
        });
        const authUrl = response?.url;
        if (!authUrl) {
          return {
            ok: false,
            status: 400,
            code: "OAUTH_START_FAILED",
            message: "Better Auth did not return an authorization URL",
          };
        }
        const parsed = new URL(authUrl);
        return {
          ok: true,
          data: {
            authorizationUrl: authUrl,
            state: parsed.searchParams.get("state") ?? "",
            mode: "provider",
            setCookies: extractSetCookies(headers),
          },
        };
      } catch (err) {
        return mapBetterAuthError(err, {
          status: 400,
          code: "OAUTH_START_FAILED",
          message: `Failed to start ${input.provider} OAuth`,
        });
      }
    }

    if (!this.#allowDevTokenPreview) {
      return {
        ok: false,
        status: 503,
        code: "OAUTH_NOT_CONFIGURED",
        message: `OAuth provider "${input.provider}" is not configured`,
      };
    }

    const state = crypto.randomUUID().replaceAll("-", "");
    this.#devOAuthStates.set(state, {
      provider: input.provider,
      redirectTo: input.redirectTo,
      expiresAtMs: this.#nowMs() + ONE_TIME_TOKEN_TTL_MS,
    });
    const callbackUrl = new URL(
      `${input.callbackBaseUrl.replace(/\/+$/, "")}/api/auth/oauth/${input.provider}/callback`,
    );
    callbackUrl.searchParams.set("state", state);
    callbackUrl.searchParams.set("code", `dev_${input.provider}_code`);

    return {
      ok: true,
      data: {
        authorizationUrl: callbackUrl.toString(),
        state,
        mode: "dev_preview",
        setCookies: [],
      },
    };
  }

  async completeDevOAuthCallback(input: {
    provider: OAuthProvider;
    state: string;
    code: string;
  }): Promise<ServiceResult<{ issued: IssuedSession; redirectTo: string }>> {
    if (!this.#allowDevTokenPreview) {
      return {
        ok: false,
        status: 503,
        code: "OAUTH_NOT_CONFIGURED",
        message: `OAuth provider "${input.provider}" is not configured`,
      };
    }

    const record = this.#devOAuthStates.get(input.state);
    this.#devOAuthStates.delete(input.state);
    if (!record || record.provider !== input.provider || record.expiresAtMs < this.#nowMs()) {
      return {
        ok: false,
        status: 401,
        code: "INVALID_OAUTH_STATE",
        message: "OAuth state is invalid or expired",
      };
    }
    if (input.code !== `dev_${input.provider}_code`) {
      return {
        ok: false,
        status: 400,
        code: "MISSING_OAUTH_CODE",
        message: "Missing authorization code",
      };
    }

    const email = `${input.provider}.dev@kipivo.dev`;
    const name = input.provider === "github" ? "GitHub Developer" : "Google Developer";

    const internal = await this.#internalAdapter();
    const existing = await internal.findUserByEmail(email);
    const user =
      existing?.user ??
      (await internal.createUser({
        email,
        name,
        emailVerified: true,
      }));
    const createdSession = await internal.createSession(user.id);
    const session = toKipivoAuthSession({ session: createdSession, user });
    if (!session) {
      return {
        ok: false,
        status: 401,
        code: "SESSION_ISSUE_FAILED",
        message: "Failed to issue dev preview session",
      };
    }

    // The preview adapter creates a session outside Better Auth's HTTP endpoints.
    // Use the same cookie settings and signing function as those endpoints.
    const { authCookies, secret } = await this.#auth.$context;
    const { name: cookieName, attributes } = authCookies.sessionToken;
    const cookie = await serializeSignedCookie(
      cookieName,
      createdSession.token,
      secret,
      attributes,
    );
    return {
      ok: true,
      data: {
        issued: {
          rawToken: createdSession.token,
          session,
          setCookies: [cookie],
        },
        redirectTo: record.redirectTo,
      },
    };
  }

  async #internalAdapter(): Promise<InternalBetterAuthAdapter> {
    const ctx = (await this.#auth.$context) as unknown as {
      internalAdapter: InternalBetterAuthAdapter;
    };
    return ctx.internalAdapter;
  }

  async #loadSessionByBearerToken(
    rawToken: string,
    fallbackUser: {
      id: string;
      email: string;
      name: string;
      emailVerified: boolean;
      createdAt: Date | string;
    },
  ): Promise<AuthSession> {
    if (rawToken) {
      const resolved = await this.#auth.api.getSession({
        headers: new Headers({ authorization: `Bearer ${rawToken}` }),
      });
      const mapped = toKipivoAuthSession(resolved);
      if (mapped) return mapped;
    }
    return {
      sessionId: `sess_${crypto.randomUUID().slice(0, 12)}`,
      expiresAt: new Date(this.#nowMs() + SESSION_TTL_MS).toISOString(),
      user: {
        id: fallbackUser.id,
        email: fallbackUser.email,
        name: fallbackUser.name,
        emailVerified: Boolean(fallbackUser.emailVerified),
        createdAt:
          fallbackUser.createdAt instanceof Date
            ? fallbackUser.createdAt.toISOString()
            : String(fallbackUser.createdAt),
      },
    };
  }
}
