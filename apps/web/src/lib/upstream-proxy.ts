export async function proxyToApiUpstream(request: Request): Promise<Response> {
  const procEnv = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process
    ?.env;
  const upstreamBase = (procEnv?.API_UPSTREAM_URL ?? "http://127.0.0.1:3001").replace(/\/+$/, "");
  const incomingUrl = new URL(request.url);
  const targetUrl = `${upstreamBase}${incomingUrl.pathname}${incomingUrl.search}`;

  const headers = new Headers(request.headers);
  headers.delete("host");
  const existingProto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
  const existingHost = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  headers.set("x-forwarded-host", existingHost || incomingUrl.host);
  headers.set("x-forwarded-proto", existingProto || incomingUrl.protocol.replace(":", ""));

  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  const body = hasBody ? await request.arrayBuffer() : undefined;

  const upstreamRes = await fetch(targetUrl, {
    method: request.method,
    headers,
    ...(body ? { body } : {}),
    redirect: "manual",
  });

  const outHeaders = new Headers(upstreamRes.headers);
  outHeaders.delete("content-encoding");
  outHeaders.delete("content-length");

  return new Response(upstreamRes.body, {
    status: upstreamRes.status,
    statusText: upstreamRes.statusText,
    headers: outHeaders,
  });
}
