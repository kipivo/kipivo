import { OpenAPIHandler } from "@orpc/openapi/fetch";
import { RPCHandler } from "@orpc/server/fetch";
import { restPrefix, rpcPrefix } from "./paths.js";
import { accountProcedures } from "./server/account.js";
import { api, type RpcDependencies } from "./server/base.js";
import { credentialsProcedures } from "./server/credentials.js";
import { apiErrorStatuses } from "./server/openapi.js";
import { preferencesProcedures } from "./server/preferences.js";
import { relayProcedures } from "./server/relay.js";
import { sessionsProcedures } from "./server/sessions.js";
import { authCapabilities, capabilities, me } from "./server/viewer.js";
import { webSearchProcedures } from "./server/web-search.js";

export { restPrefix, rpcPrefix };
export type { RelayConfig } from "./server/base.js";
export { generateOpenApiSpec } from "./server/openapi.js";
export { searchDeepSeek, WebSearchError } from "./server/web-search.js";

const router = api.router({
  authCapabilities,
  capabilities,
  me,
  preferences: preferencesProcedures,
  sessions: sessionsProcedures,
  account: accountProcedures,
  credentials: credentialsProcedures,
  webSearch: webSearchProcedures,
  relay: relayProcedures,
});

export function createRpcHandlers(deps: RpcDependencies) {
  const options = { errorStatuses: apiErrorStatuses };
  const rpc = new RPCHandler(router, options);
  const rest = new OpenAPIHandler(router, options);

  async function dispatch(
    request: Request,
    handler: typeof rpc | typeof rest,
    prefix: `/${string}`,
  ) {
    const setCookies: string[] = [];
    const result = await handler.handle(request, {
      prefix,
      context: { ...deps, headers: request.headers, setCookies },
    });
    if (!result.matched) return;
    for (const cookie of setCookies) result.response.headers.append("set-cookie", cookie);
    return result.response;
  }

  return {
    rpc: (request: Request) => dispatch(request, rpc, rpcPrefix),
    rest: (request: Request) => dispatch(request, rest, restPrefix),
  };
}
