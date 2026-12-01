import {
  getOAuthProviderApi,
  oauthProvider,
  verifyOAuthQueryParams,
  type OAuthOptions,
} from "@better-auth/oauth-provider";
import { id } from "@kipivo/protocol";
import { APIError, createAuthEndpoint, sessionMiddleware } from "better-auth/api";
import { z } from "zod";
import { personalWorkspace } from "../access";
import type { Db } from "@kipivo/db/factory";

export const mcpScopes = ["read:runs", "write:dispatch"] as const;
const scopeSchema = z.array(z.enum(mcpScopes)).nonempty().max(2);
export const mcpResource = (baseUrl: string) => new URL("/mcp", baseUrl).href;

export function mcpOAuth(db: Db, baseUrl: string) {
  const resource = mcpResource(baseUrl);
  const options = {
    loginPage: "/oauth/consent",
    consentPage: "/oauth/consent",
    scopes: [...mcpScopes],
    grantTypes: ["authorization_code"],
    advertisedMetadata: { scopes_supported: [...mcpScopes] },
    allowDynamicClientRegistration: true,
    allowUnauthenticatedClientRegistration: true,
    disableJwtPlugin: true,
    accessTokenExpiresIn: 15 * 60,
    resources: [resource],
    clientRegistrationDefaultResources: [resource],
    postLogin: {
      page: "/oauth/consent",
      shouldRedirect: () => false,
      consentReferenceId: async ({ user }) => (await personalWorkspace(db, user.id)).id,
    },
    customAccessTokenClaims: ({ referenceId }) => ({ kipivo_workspace: referenceId }),
  } satisfies OAuthOptions<string[]>;
  const provider = oauthProvider(options);
  const endpoints = {
    mcpIdentity: createAuthEndpoint(
      "/kipivo/mcp-identity",
      {
        method: "POST",
        metadata: { SERVER_ONLY: true },
        body: z.object({ token: z.string().min(1).max(1_024) }),
      },
      async (ctx) => {
        const claims = await getOAuthProviderApi(ctx, options).requireActiveAccessToken(
          ctx.body.token,
        );
        const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
        const userId = id.safeParse(claims.sub);
        const workspaceId = id.safeParse(claims.kipivo_workspace);
        const scopes = scopeSchema.safeParse(
          typeof claims.scope === "string" ? claims.scope.split(" ") : undefined,
        );
        if (
          !userId.success ||
          !workspaceId.success ||
          !scopes.success ||
          !audience.includes(resource) ||
          claims.cnf
        )
          throw new APIError("UNAUTHORIZED", { error: "invalid_token" });
        return { userId: userId.data, workspaceId: workspaceId.data, scopes: scopes.data };
      },
    ),
    mcpConsentInfo: createAuthEndpoint(
      "/kipivo/mcp-consent",
      {
        method: "GET",
        use: [sessionMiddleware],
        query: z.object({ query: z.string().min(1).max(8_192) }),
        metadata: { noStore: true },
      },
      async (ctx) => {
        if (!(await verifyOAuthQueryParams(ctx.query.query, ctx.context.secret)))
          throw new APIError("BAD_REQUEST", { error: "invalid_request" });
        const params = new URLSearchParams(ctx.query.query);
        const scopes = scopeSchema.safeParse(params.get("scope")?.split(" "));
        const clientId = params.get("client_id");
        const redirect = params.get("redirect_uri");
        if (
          !clientId ||
          !redirect ||
          !scopes.success ||
          !params.getAll("resource").includes(resource)
        )
          throw new APIError("BAD_REQUEST", { error: "invalid_request" });
        const client = await getOAuthProviderApi(ctx, options).getClient(clientId);
        if (!client || client.disabled)
          throw new APIError("BAD_REQUEST", { error: "invalid_client" });
        const workspace = await personalWorkspace(db, ctx.context.session.user.id);
        const destination = new URL(redirect);
        return ctx.json({
          clientName: client.name ?? clientId,
          clientOrigin: destination.origin === "null" ? destination.protocol : destination.origin,
          workspaceName: workspace.name,
          scopes: scopes.data,
        });
      },
    ),
  };
  return { provider, endpoints };
}
