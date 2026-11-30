import { lookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { Readable } from "node:stream";
import { checkServerIdentity } from "node:tls";
import ipaddr from "ipaddr.js";

const responseLimit = 2 * 1024 * 1024;
const requestLimit = 128 * 1024;
const permittedHeaders = new Set([
  "accept",
  "api-key",
  "anthropic-version",
  "authorization",
  "content-type",
  "last-event-id",
  "mcp-protocol-version",
  "mcp-session-id",
  "x-api-key",
]);

export class IntegrationNetworkError extends Error {
  constructor() {
    super("MCP endpoint is unavailable or does not satisfy network policy");
  }
}

export function integrationUrl(value: string, allowLoopback = false) {
  const endpoint = URL.parse(value);
  if (
    !endpoint ||
    endpoint.username ||
    endpoint.password ||
    endpoint.hash ||
    (endpoint.protocol !== "https:" && !(allowLoopback && endpoint.protocol === "http:"))
  )
    throw new IntegrationNetworkError();
  return endpoint;
}

type Resolver = (hostname: string) => Promise<readonly { address: string }[]>;

export async function resolveIntegrationHost(
  host: string,
  allowLoopback = false,
  resolve: Resolver = (name) => lookup(name, { all: true, verbatim: true }),
) {
  const hostname = host.replace(/^\[|\]$/g, "");
  const addresses = isIP(hostname) ? [{ address: hostname }] : await resolve(hostname);
  if (
    !addresses.length ||
    addresses.some(({ address }) => {
      if (!ipaddr.isValid(address)) return true;
      const range = ipaddr.process(address).range();
      return range !== "unicast" && !(allowLoopback && range === "loopback");
    })
  )
    throw new IntegrationNetworkError();
  return addresses[0]!.address;
}

export class IntegrationResponseTooLarge extends IntegrationNetworkError {}

export type IntegrationTransport = { resolve?: Resolver; requestHttps?: typeof httpsRequest };

export function integrationFetch(
  endpoint: URL,
  lifetime: AbortSignal,
  allowLoopback = false,
  options: IntegrationTransport & {
    maxResponseBytes?: number;
    maxRequestBytes?: number;
    methods?: readonly string[];
  } = {},
) {
  return async (input: string | URL, init?: RequestInit): Promise<Response> => {
    const url = integrationUrl(String(input), allowLoopback);
    if (url.origin !== endpoint.origin) throw new IntegrationNetworkError();
    const signal = init?.signal ? AbortSignal.any([init.signal, lifetime]) : lifetime;
    const method = init?.method ?? "GET";
    if (!(options.methods ?? ["GET", "POST", "DELETE"]).includes(method))
      throw new IntegrationNetworkError();
    const body = init?.body;
    const binary = options.maxRequestBytes !== undefined && body instanceof Uint8Array;
    const bytes = typeof body === "string" ? Buffer.byteLength(body) : binary ? body.byteLength : 0;
    if (
      body != null &&
      ((!binary && typeof body !== "string") || bytes > (options.maxRequestBytes ?? requestLimit))
    )
      throw new IntegrationNetworkError();
    const headers = new Headers();
    new Headers(init?.headers).forEach((value, header) => {
      if (permittedHeaders.has(header)) headers.set(header, value);
    });
    headers.set("host", url.host);
    if (typeof body === "string" || binary) headers.set("content-length", String(bytes));
    try {
      signal.throwIfAborted();
      const address = await resolveIntegrationHost(url.hostname, allowLoopback, options.resolve);
      signal.throwIfAborted();
      if (url.protocol === "http:" && ipaddr.process(address).range() !== "loopback")
        throw new IntegrationNetworkError();
      // Connect directly to the validated address. Verify TLS against the configured host.
      const hostname = url.hostname.replace(/^\[|\]$/g, "");
      const request =
        url.protocol === "https:" ? (options.requestHttps ?? httpsRequest) : httpRequest;
      return await new Promise<Response>((resolve, reject) => {
        const upstream = request(
          {
            hostname: address,
            port: url.port || (url.protocol === "https:" ? 443 : 80),
            ...(url.protocol === "https:"
              ? {
                  servername: isIP(hostname) ? "" : hostname,
                  rejectUnauthorized: true,
                  checkServerIdentity: (
                    _host: string,
                    certificate: Parameters<typeof checkServerIdentity>[1],
                  ) => checkServerIdentity(hostname, certificate),
                }
              : {}),
            path: `${url.pathname}${url.search}`,
            method,
            headers: Object.fromEntries(headers),
            agent: false,
            signal,
          },
          (response) => {
            const status = response.statusCode ?? 502;
            if (status >= 300 && status < 400) {
              response.destroy();
              reject(new IntegrationNetworkError());
              return;
            }
            const outputHeaders = new Headers();
            for (const [key, value] of Object.entries(response.headers)) {
              if (typeof value === "string") outputHeaders.set(key, value);
            }
            if (status === 204 || status === 205) {
              response.resume();
              resolve(new Response(null, { status, headers: outputHeaders }));
              return;
            }
            let received = 0;
            const stream = Readable.toWeb(response) as unknown as ReadableStream<Uint8Array>;
            const limited = stream.pipeThrough(
              new TransformStream<Uint8Array, Uint8Array>({
                transform(chunk, controller) {
                  received += chunk.byteLength;
                  if (received > (options.maxResponseBytes ?? responseLimit))
                    throw new IntegrationResponseTooLarge();
                  controller.enqueue(chunk);
                },
              }),
            );
            resolve(new Response(limited, { status, headers: outputHeaders }));
          },
        );
        upstream.once("error", () => reject(new IntegrationNetworkError()));
        upstream.end(typeof body === "string" || binary ? body : undefined);
      });
    } catch {
      throw new IntegrationNetworkError();
    }
  };
}
