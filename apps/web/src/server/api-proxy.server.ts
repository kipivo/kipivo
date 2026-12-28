import { clientIp, clientIpHeader } from "@kipivo/auth/proxy";
import { readWebSettings } from "@kipivo/config/env";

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

function readSettings(raw: NodeJS.ProcessEnv) {
  const { API_URL, API_UPSTREAM_URL, API_PORT, WEB_TRUSTED_PROXY_IPS } = raw;
  return {
    API_URL,
    API_UPSTREAM_URL,
    API_PORT,
    WEB_TRUSTED_PROXY_IPS,
    ...readWebSettings(raw),
  };
}

let settings: ReturnType<typeof readSettings> | undefined;

export async function proxyToApi(request: Request) {
  // Reuse only validated configuration. A changed, invalid value must fail before forwarding.
  if (
    !settings ||
    settings.API_URL !== process.env.API_URL ||
    settings.API_UPSTREAM_URL !== process.env.API_UPSTREAM_URL ||
    settings.API_PORT !== process.env.API_PORT ||
    settings.WEB_TRUSTED_PROXY_IPS !== process.env.WEB_TRUSTED_PROXY_IPS
  ) {
    settings = readSettings(process.env);
  }
  const { upstream, peers } = settings;
  const { pathname, search } = new URL(request.url);
  const headers = new Headers();
  for (const name of requestHeaders) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  const ip = clientIp(request, peers);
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
    const response = await fetch(upstream + pathname + search, init);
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
