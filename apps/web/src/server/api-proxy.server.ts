import { clientIp, clientIpHeader, trustedProxyIps } from "@kipivo/auth/proxy";
import { defineEnv, z } from "@voidmix/env";

const origin = z
  .url({ protocol: /^https?$/ })
  .refine((value) => {
    const url = new URL(value);
    return value === url.origin || value === url.origin + "/";
  })
  .transform((value) => new URL(value).origin)
  .default("http://127.0.0.1:3101");

const requestHeaders = [
  "accept",
  "access-control-request-headers",
  "access-control-request-method",
  "authorization",
  "content-type",
  "cookie",
  "origin",
  "referer",
  "sec-fetch-dest",
  "sec-fetch-mode",
  "sec-fetch-site",
  "user-agent",
];

function readSettings(upstream: string | undefined, peers: string | undefined) {
  const env = defineEnv({
    runtimeEnv: { API_UPSTREAM_URL: upstream, WEB_TRUSTED_PROXY_IPS: peers },
    server: {
      API_UPSTREAM_URL: origin,
      WEB_TRUSTED_PROXY_IPS: trustedProxyIps.prefault("none"),
    },
  });
  return { upstream, peers, env };
}

let settings: ReturnType<typeof readSettings> | undefined;

export async function proxyToApi(request: Request) {
  const { API_UPSTREAM_URL: upstream, WEB_TRUSTED_PROXY_IPS: peers } = process.env;
  // Reuse only validated configuration. A changed, invalid value must fail before forwarding.
  if (!settings || settings.upstream !== upstream || settings.peers !== peers) {
    settings = readSettings(upstream, peers);
  }
  const { API_UPSTREAM_URL, WEB_TRUSTED_PROXY_IPS } = settings.env;
  const { pathname, search } = new URL(request.url);
  const headers = new Headers();
  for (const name of requestHeaders) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  const ip = clientIp(request, WEB_TRUSTED_PROXY_IPS);
  if (ip) headers.set(clientIpHeader, ip);

  // Keep the incoming Origin for Better Auth. Only the configured server receives cookies.
  const init = {
    method: request.method,
    headers,
    body: request.body,
    duplex: "half",
    signal: request.signal,
    redirect: "manual",
  } as const;
  try {
    const response = await fetch(API_UPSTREAM_URL + pathname + search, init);
    const outgoing = new Headers(response.headers);
    // Fetch decodes response bodies and the web server owns transfer framing.
    for (const header of [
      "content-encoding",
      "content-length",
      "transfer-encoding",
      "connection",
    ]) {
      outgoing.delete(header);
    }
    outgoing.set("cache-control", "no-store");
    return new Response(response.body, { status: response.status, headers: outgoing });
  } catch {
    return Response.json(
      { error: "API_UNAVAILABLE" },
      { status: 502, headers: { "cache-control": "no-store" } },
    );
  }
}
