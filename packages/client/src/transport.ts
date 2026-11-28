import type { contract } from "@kipivo/protocol";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { ContractRouterClient } from "@orpc/contract";

export type KipivoRpc = ContractRouterClient<typeof contract>;

export interface ClientOptions {
  baseUrl: string;
  fetch: (input: Request | string, init?: RequestInit) => Promise<Response>;
  auth:
    | { kind: "cookie" }
    | { kind: "bearer"; getToken: () => string | null | Promise<string | null> };
}

export function createTransport({ baseUrl, fetch: hostFetch, auth }: ClientOptions) {
  const url = (path: string) => new URL(`${baseUrl.replace(/\/+$/, "")}/${path}`);
  const credentials = auth.kind === "cookie" ? "include" : "omit";
  const authHeaders = async (): Promise<Record<string, string>> => {
    const token = auth.kind === "bearer" ? await auth.getToken() : null;
    return token ? { Authorization: `Bearer ${token}` } : {};
  };
  const rpc: KipivoRpc = createORPCClient(
    new RPCLink({
      url: url("rpc"),
      headers: authHeaders,
      fetch: (request, init) => hostFetch(request, { ...init, credentials }),
    }),
  );

  return {
    rpc,
    async openStream(topics: readonly string[], signal: AbortSignal) {
      const endpoint = url("sse");
      for (const topic of new Set(topics)) endpoint.searchParams.append("topic", topic);
      return hostFetch(endpoint.toString(), {
        credentials,
        headers: { Accept: "text/event-stream", ...(await authHeaders()) },
        signal,
      });
    },
  };
}
