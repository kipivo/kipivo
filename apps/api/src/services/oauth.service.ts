import {
  type InternalBetterAuthAdapter,
  type ServiceResult,
  ONE_TIME_TOKEN_TTL_MS,
  mapBetterAuthError,
  extractSetCookies,
} from "./auth-adapter.js";
import { serializeSignedCookie } from "better-call";

import type { OAuthProvider } from "@kipivo/auth";
import {
  toKipivoAuthSession,
  type BetterAuthOAuthProviderConfig,
  type KipivoBetterAuth,
} from "@kipivo/auth/server";
import type { IssuedSession } from "./auth.service.js";
export class OAuthService {
  readonly #devOAuthStates = new Map<
    string,
    { provider: OAuthProvider; redirectTo: string; expiresAtMs: number }
  >();
  constructor(
    private readonly deps: {
      auth: KipivoBetterAuth;
      internalAdapter: () => Promise<InternalBetterAuthAdapter>;
      oauthConfigs: Partial<Record<OAuthProvider, BetterAuthOAuthProviderConfig>>;
      oauthOrigins: ReadonlySet<string>;
      allowDevTokenPreview: boolean;
      nowMs: () => number;
    },
  ) {}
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
      !this.deps.oauthOrigins.has(target.origin) ||
      !this.deps.oauthOrigins.has(input.callbackBaseUrl)
    ) {
      return { ok: false, status: 400, code: "INVALID_INPUT", message: "Invalid OAuth redirect" };
    }
    const configured = this.deps.oauthConfigs[input.provider];
    if (configured) {
      try {
        const { response, headers } = await this.deps.auth.api.signInSocial({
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

    if (!this.deps.allowDevTokenPreview) {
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
      expiresAtMs: this.deps.nowMs() + ONE_TIME_TOKEN_TTL_MS,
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
    if (!this.deps.allowDevTokenPreview) {
      return {
        ok: false,
        status: 503,
        code: "OAUTH_NOT_CONFIGURED",
        message: `OAuth provider "${input.provider}" is not configured`,
      };
    }

    const record = this.#devOAuthStates.get(input.state);
    this.#devOAuthStates.delete(input.state);
    if (!record || record.provider !== input.provider || record.expiresAtMs < this.deps.nowMs()) {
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

    const internal = await this.deps.internalAdapter();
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
    const { authCookies, secret } = await this.deps.auth.$context;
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
}
