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
    origin: "http://kipivo.local",
    url: "/rpc",
    fetch: async (input, init) => {
      const req = new Request(input, init);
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
            // A restarted daemon can bind the same path while its old socket is still pooled.
            agent: false,
            socketPath: options.socketPath,
            path: `${url.pathname}${url.search}`,
            method: req.method,
            headers,
          },
          (res) => {
            // A restart can also interrupt a response after headers arrived.
            res.on("error", reject);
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

export interface StreamUdsEventsOptions {
  socketPath: string;
  token: string;
  workspaceId: string;
  afterSeq?: number;
  signal?: AbortSignal;
  onEvent: (event: Record<string, unknown>) => void | Promise<void>;
}

/**
 * Subscribe to the local Core daemon's UDS SSE endpoint (`GET /events/stream`)
 * and invoke `onEvent` for each parsed domain event frame until aborted or closed.
 */
export async function streamLocalUdsEvents(options: StreamUdsEventsOptions): Promise<void> {
  const qs = new URLSearchParams({
    workspaceId: options.workspaceId,
    afterSeq: String(options.afterSeq ?? 0),
  });

  await new Promise<void>((resolve, reject) => {
    const req = http.request(
      {
        agent: false,
        socketPath: options.socketPath,
        path: `/events/stream?${qs.toString()}`,
        method: "GET",
        headers: {
          authorization: `Bearer ${options.token}`,
          accept: "text/event-stream",
        },
      },
      (res) => {
        if ((res.statusCode ?? 500) >= 400) {
          reject(new Error(`SSE stream failed with HTTP ${res.statusCode ?? 500}`));
          res.resume();
          return;
        }

        let buffer = "";
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          resolve();
        };

        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          buffer += chunk;
          let splitIdx = buffer.indexOf("\n\n");
          while (splitIdx !== -1) {
            const rawBlock = buffer.slice(0, splitIdx);
            buffer = buffer.slice(splitIdx + 2);
            const dataLines = rawBlock
              .split(/\r?\n/)
              .filter((line) => line.startsWith("data:"))
              .map((line) => line.slice(5).trim());
            if (dataLines.length > 0) {
              const payloadText = dataLines.join("\n");
              try {
                const parsed = JSON.parse(payloadText) as Record<string, unknown>;
                void options.onEvent(parsed);
              } catch {
                // Ignore non-JSON heartbeat/comment frames
              }
            }
            splitIdx = buffer.indexOf("\n\n");
          }
        });
        res.on("end", finish);
        res.on("close", finish);
        res.on("error", (err) => {
          if (options.signal?.aborted) {
            finish();
          } else {
            reject(err);
          }
        });
      },
    );

    const onAbort = () => {
      req.destroy();
      resolve();
    };
    if (options.signal) {
      if (options.signal.aborted) {
        onAbort();
        return;
      }
      const signal = options.signal;
      signal.addEventListener("abort", onAbort, { once: true });
      req.once("close", () => signal.removeEventListener("abort", onAbort));
    }

    req.on("error", (err) => {
      if (options.signal?.aborted) {
        resolve();
      } else {
        reject(err);
      }
    });
    req.end();
  });
}
