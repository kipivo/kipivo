import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { CoreContract } from "@kipivo/contract/core";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { ContractRouterClient } from "@orpc/contract";

export interface LocalDaemonDiscovery {
  pid: number;
  hostId: string;
  socketPath: string;
  token: string;
  version: string;
  startedAt: string;
}

export type LocalCoreRpcClient = ContractRouterClient<CoreContract>;

export function readDaemonDiscovery(stateDir?: string): LocalDaemonDiscovery {
  const dir = stateDir ?? path.join(os.homedir(), ".kipivo");
  const infoPath = path.join(dir, "run", "core.json");
  if (!fs.existsSync(infoPath)) {
    throw new Error(`Kipivo daemon is not running (missing ${infoPath}). Start with: kipivo serve`);
  }
  return JSON.parse(fs.readFileSync(infoPath, "utf8")) as LocalDaemonDiscovery;
}

export function createLocalUdsClient(options: {
  socketPath: string;
  token: string;
}): LocalCoreRpcClient {
  const link = new RPCLink({
    url: "http://kipivo.local/rpc",
    fetch: async (input, init) => {
      const req = input instanceof Request ? input : new Request(input, init);
      const url = new URL(req.url);
      const headers: Record<string, string> = {};
      req.headers.forEach((value, key) => {
        headers[key] = value;
      });
      headers.authorization = `Bearer ${options.token}`;

      const bodyBuffer =
        req.method === "GET" || req.method === "HEAD"
          ? undefined
          : Buffer.from(await req.arrayBuffer());
      if (bodyBuffer) {
        headers["content-length"] = String(bodyBuffer.byteLength);
      }

      return await new Promise<Response>((resolve, reject) => {
        const httpReq = http.request(
          {
            socketPath: options.socketPath,
            path: `${url.pathname}${url.search}`,
            method: req.method,
            headers,
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on("data", (chunk: Buffer) => chunks.push(chunk));
            res.on("end", () => {
              const responseHeaders = new Headers();
              for (const [k, v] of Object.entries(res.headers)) {
                if (Array.isArray(v)) {
                  for (const item of v) responseHeaders.append(k, item);
                } else if (v !== undefined) {
                  responseHeaders.set(k, v);
                }
              }
              resolve(
                new Response(Buffer.concat(chunks), {
                  status: res.statusCode ?? 500,
                  headers: responseHeaders,
                }),
              );
            });
          },
        );
        httpReq.on("error", reject);
        if (bodyBuffer) {
          httpReq.write(bodyBuffer);
        }
        httpReq.end();
      });
    },
  });

  return createORPCClient<LocalCoreRpcClient>(link);
}
