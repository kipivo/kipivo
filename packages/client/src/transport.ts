import {
  fileMetadata,
  id,
  traceParent,
  usagePeriod,
  type DiagnosticEvent,
  type UsagePeriod,
  transcriptionCapability,
  transcriptionResult,
  type voiceMime,
  type contract,
  type FileMetadata,
} from "@kipivo/protocol";
import { createORPCClient, ORPCError } from "@orpc/client";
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
      headers: async () => ({ ...(await authHeaders()), traceparent: traceParent() }),
      fetch: (request, init) => hostFetch(request, { ...init, credentials }),
    }),
  );

  async function requestApi(path: string, init?: RequestInit) {
    const response = await hostFetch(url(path).toString(), {
      ...init,
      credentials,
      headers: { ...(await authHeaders()), ...init?.headers },
    });
    if (response.ok) return response;
    switch (response.status) {
      case 502:
        throw new ORPCError("BAD_GATEWAY");
      case 503:
        throw new ORPCError("SERVICE_UNAVAILABLE");
      case 401:
        throw new ORPCError("UNAUTHORIZED");
      case 403:
        throw new ORPCError("FORBIDDEN");
      case 404:
        throw new ORPCError("NOT_FOUND");
      case 413:
        throw new ORPCError("PAYLOAD_TOO_LARGE");
      case 415:
        throw new ORPCError("UNSUPPORTED_MEDIA_TYPE");
      default:
        throw new ORPCError("BAD_REQUEST");
    }
  }
  const files = {
    async upload(
      workspaceId: string,
      filename: string,
      mimeType: FileMetadata["mimeType"],
      body: NonNullable<RequestInit["body"]>,
    ) {
      const response = await requestApi(`api/files/${id.parse(workspaceId)}`, {
        method: "POST",
        body,
        headers: {
          "Content-Type": mimeType,
          "X-Kipivo-Filename": encodeURIComponent(filename),
        },
      });
      return fileMetadata.parse(await response.json());
    },
    async metadata(fileId: string, signal?: AbortSignal) {
      const response = await requestApi(`api/files/${id.parse(fileId)}/meta`, { signal });
      return fileMetadata.parse(await response.json());
    },
    download(fileId: string, signal?: AbortSignal) {
      return requestApi(`api/files/${id.parse(fileId)}`, { signal });
    },
    async imageSource(fileId: string) {
      return { uri: url(`api/files/${id.parse(fileId)}`).toString(), headers: await authHeaders() };
    },
  };

  const voice = {
    async available(workspaceId: string, signal?: AbortSignal) {
      const response = await requestApi(`api/transcribe?workspaceId=${id.parse(workspaceId)}`, {
        signal,
      });
      return transcriptionCapability.parse(await response.json()).transcriptionEnabled;
    },
    async transcribe(
      workspaceId: string,
      mime: typeof voiceMime._output,
      audio: NonNullable<RequestInit["body"]>,
      signal?: AbortSignal,
    ) {
      const response = await requestApi(`api/transcribe?workspaceId=${id.parse(workspaceId)}`, {
        method: "POST",
        headers: { "Content-Type": mime },
        body: audio,
        signal,
      });
      return transcriptionResult.parse(await response.json());
    },
  };
  return {
    rpc,
    exportWorkspace: (workspaceId: string, signal?: AbortSignal) =>
      requestApi(`api/workspaces/${id.parse(workspaceId)}/export`, { signal }),
    exportUsage: (workspaceId: string, period: UsagePeriod, signal?: AbortSignal) =>
      requestApi(
        `api/workspaces/${id.parse(workspaceId)}/usage.csv?period=${usagePeriod.parse(period)}`,
        { signal },
      ),
    diagnostics: {
      async enabled(signal?: AbortSignal) {
        const response = await requestApi("api/diagnostics", { signal });
        return ((await response.json()) as { enabled?: boolean }).enabled === true;
      },
      async send(report: DiagnosticEvent) {
        await requestApi("api/diagnostics", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(report),
        });
      },
    },
    voice,
    files,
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
