import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { integrationFetch, IntegrationNetworkError, integrationUrl } from "./network";

export type RemoteMcp = {
  endpointUrl: string;
  transport: "streamable_http" | "sse";
  headers?: Record<string, string>;
};

export async function withMcp<T>(
  server: RemoteMcp,
  use: (client: Client, signal: AbortSignal) => Promise<T>,
  options: { signal?: AbortSignal; allowLoopback?: boolean } = {},
) {
  const deadline = AbortSignal.timeout(8_000);
  const close = new AbortController();
  const signal = AbortSignal.any([
    deadline,
    close.signal,
    ...(options.signal ? [options.signal] : []),
  ]);
  const endpoint = integrationUrl(server.endpointUrl, options.allowLoopback);
  const config = {
    requestInit: { headers: server.headers, redirect: "error" as const },
    fetch: integrationFetch(endpoint, signal, options.allowLoopback),
  };
  const transport =
    server.transport === "sse"
      ? new SSEClientTransport(endpoint, config)
      : new StreamableHTTPClientTransport(endpoint, config);
  const client = new Client({ name: "kipivo", version: "1" });
  try {
    // Legacy servers may hold the event stream without ever sending an endpoint message.
    const connecting = client.connect(transport, { signal });
    if (signal.aborted) throw new IntegrationNetworkError();
    await new Promise<void>((resolve, reject) => {
      const aborted = () => reject(new IntegrationNetworkError());
      signal.addEventListener("abort", aborted, { once: true });
      void connecting
        .then(resolve, reject)
        .finally(() => signal.removeEventListener("abort", aborted));
    });
    return await use(client, signal);
  } catch {
    throw new IntegrationNetworkError();
  } finally {
    // End active HTTP streams and never keep a connection open across Bot invocations.
    close.abort();
    await client.close().catch(() => {});
  }
}

export function discoverTools(server: RemoteMcp, options?: Parameters<typeof withMcp>[2]) {
  return withMcp(
    server,
    async (client, signal) => {
      const tools = new Map<string, { name: string; description: string }>();
      let cursor: string | undefined;
      for (let page = 0; page < 4 && tools.size < 100; page++) {
        const result = await client.listTools(cursor ? { cursor } : undefined, { signal });
        for (const tool of result.tools) {
          if (tools.size === 100) break;
          if (!/^[a-zA-Z0-9_.-]{1,128}$/.test(tool.name)) continue;
          tools.set(tool.name, {
            name: tool.name,
            description: tool.description?.slice(0, 512) ?? "",
          });
        }
        if (!result.nextCursor || result.nextCursor === cursor) break;
        cursor = result.nextCursor;
      }
      return [...tools.values()];
    },
    options,
  );
}
