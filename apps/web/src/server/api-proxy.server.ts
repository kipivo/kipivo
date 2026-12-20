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

export async function proxyToApi(request: Request) {
  const { API_UPSTREAM_URL, WEB_TRUSTED_PROXY_IPS } = defineEnv({
    server: {
      API_UPSTREAM_URL: origin,
      WEB_TRUSTED_PROXY_IPS: trustedProxyIps.prefault("none"),
    },
  });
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
    const upstream = await fetch(API_UPSTREAM_URL + pathname + search, init);
    const outgoing = new Headers(upstream.headers);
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
    return new Response(upstream.body, { status: upstream.status, headers: outgoing });
  } catch {
    return Response.json(
      { error: "API_UNAVAILABLE" },
      { status: 502, headers: { "cache-control": "no-store" } },
    );
  }
}
