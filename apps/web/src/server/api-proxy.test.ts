import assert from "node:assert/strict";
import { BlockList } from "node:net";
import { beforeEach, expect, test, vi } from "vitest";
import { proxyToApi } from "./api-proxy.server.js";

const publicOrigin = "https://app.example.com";
const upstream = "https://api.example.com";
const route = "/api/auth/sign-in/email?remember=true";

beforeEach(() => {
  vi.stubEnv("API_URL", undefined);
  vi.stubEnv("API_UPSTREAM_URL", undefined);
  vi.stubEnv("API_PORT", undefined);
  vi.stubEnv("WEB_TRUSTED_PROXY_IPS", undefined);
});

test("legacy destinations and new URLs never silently redirect cookies on a conflict", async () => {
  const send = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("ok"));
  const forward = () =>
    proxyToApi(new Request(publicOrigin + route, { headers: { cookie: "fixture=session" } }));
  vi.stubEnv("API_PORT", "4141");
  await forward();
  vi.stubEnv("API_UPSTREAM_URL", upstream);
  await forward();
  vi.stubEnv("API_URL", upstream + "/");
  await forward();
  vi.stubEnv("API_URL", "https://other.example.test");
  await assert.rejects(forward(), /API_URL.*API_UPSTREAM_URL/);
  vi.stubEnv("API_UPSTREAM_URL", undefined);
  await forward();
  assert.deepEqual(
    send.mock.calls.map(([url]) => new URL(String(url)).origin),
    ["http://127.0.0.1:4141", upstream, upstream, "https://other.example.test"],
  );
});

test("forwards the browser origin and cookies to the configured API only", async () => {
  vi.stubEnv("API_URL", upstream + "/");

  const cookies = ["session=example; HttpOnly; Secure", "other=; Max-Age=0"] as const;
  const response = new Response("ok", {
    headers: [
      ["set-cookie", cookies[0]],
      ["set-cookie", cookies[1]],
      ["content-encoding", "gzip"],
      ["content-length", "200"],
    ],
  });
  const send = vi.spyOn(globalThis, "fetch").mockResolvedValue(response);
  const request = new Request(publicOrigin + route, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: publicOrigin,
      cookie: "session=example",
      "x-forwarded-host": "other.example",
      "x-real-ip": "192.0.2.7",
      "x-forwarded-for": "192.0.2.7",
      forwarded: "host=other.example",
    },
    body: "{}",
  });
  const received = await proxyToApi(request);

  expect(send).toHaveBeenCalledTimes(1);
  const [target, init] = send.mock.calls[0]!;
  assert.equal(target, upstream + route);
  assert.equal(init?.redirect, "manual");
  const sent = new Request(target, init);
  assert.equal(sent.method, "POST");
  assert.equal(sent.headers.get("cookie"), "session=example");
  assert.equal(sent.headers.get("origin"), publicOrigin);
  assert.equal(sent.headers.has("x-forwarded-host"), false);
  assert.equal(sent.headers.has("x-real-ip"), false);
  assert.equal(sent.headers.has("x-forwarded-for"), false);
  assert.equal(sent.headers.has("forwarded"), false);
  assert.equal(await sent.text(), "{}");
  assert.deepEqual(received.headers.getSetCookie(), cookies);
  assert.equal(received.headers.get("cache-control"), "no-store");
  assert.equal(received.headers.has("content-length"), false);
  assert.equal(received.headers.has("content-encoding"), false);
  assert.equal(await received.text(), "ok");
});

test("desktop preflights preserve the exact origin, method and requested headers", async () => {
  const headers = {
    origin: "tauri://localhost",
    "access-control-request-method": "POST",
    "access-control-request-headers": "authorization, content-type",
  };
  const send = vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(null, {
      status: 204,
      headers: { "access-control-allow-origin": headers.origin, vary: "Origin" },
    }),
  );
  const response = await proxyToApi(
    new Request(publicOrigin + "/api/auth/sign-out", {
      method: "OPTIONS",
      headers,
    }),
  );
  const [, init] = send.mock.calls[0]!;
  assert.equal(init?.method, "OPTIONS");
  for (const [name, value] of Object.entries(headers)) {
    assert.equal(new Headers(init?.headers).get(name), value);
  }
  assert.equal(response.status, 204);
  assert.equal(response.headers.get("access-control-allow-origin"), headers.origin);
  assert.equal(response.headers.get("vary"), "Origin");
});

test("the proxy rebuilds client identity from a connection or a trusted edge", async () => {
  vi.stubEnv("WEB_TRUSTED_PROXY_IPS", "192.0.2.10");
  const send = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("ok"));
  const headers = { "x-real-ip": "198.51.100.1", "x-forwarded-for": "198.51.100.3" };
  for (const ip of ["192.0.2.1", "192.0.2.10"]) {
    await proxyToApi(Object.assign(new Request(publicOrigin + route, { headers }), { ip }));
  }
  const forwarded = send.mock.calls.map(([, init]) => new Headers(init?.headers));
  assert.deepEqual(
    forwarded.map((h) => h.get("x-real-ip")),
    ["192.0.2.1", "198.51.100.1"],
  );
  assert.ok(forwarded.every((h) => !h.has("x-forwarded-for")));
});

test("reports a gateway failure without disclosing the internal address", async () => {
  vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("private API address"));
  const received = await proxyToApi(new Request(publicOrigin + "/api/health"));
  assert.equal(received.status, 502);
  assert.deepEqual(await received.json(), { error: "API_UNAVAILABLE" });
});

test("the proxy reuses validated settings but reads identity and cookies per request", async () => {
  vi.stubEnv("API_URL", "https://first.example.test");
  vi.stubEnv("WEB_TRUSTED_PROXY_IPS", "192.0.2.20");
  const register = vi.spyOn(BlockList.prototype, "addAddress");
  const send = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("ok"));
  const forward = (id: number) =>
    proxyToApi(
      Object.assign(
        new Request(publicOrigin + route, {
          headers: { "x-real-ip": "198.51.100." + id, cookie: "example=" + id },
        }),
        { ip: "192.0.2.20" },
      ),
    );
  await forward(1);
  await forward(2);
  expect(register).toHaveBeenCalledTimes(1);
  vi.stubEnv("API_URL", "https://second.example.test");
  await forward(3);
  vi.stubEnv("WEB_TRUSTED_PROXY_IPS", "none");
  await forward(4);
  assert.deepEqual(
    send.mock.calls.map(([url, init]) => {
      const headers = new Headers(init?.headers);
      return [new URL(String(url)).hostname, headers.get("x-real-ip"), headers.get("cookie")];
    }),
    [
      ["first.example.test", "198.51.100.1", "example=1"],
      ["first.example.test", "198.51.100.2", "example=2"],
      ["second.example.test", "198.51.100.3", "example=3"],
      ["second.example.test", "192.0.2.20", "example=4"],
    ],
  );
  vi.stubEnv("WEB_TRUSTED_PROXY_IPS", "*");
  await assert.rejects(forward(5));
  vi.stubEnv("WEB_TRUSTED_PROXY_IPS", "none");
  vi.stubEnv("API_URL", "https://invalid.example.test/path");
  await assert.rejects(forward(6));
  expect(send).toHaveBeenCalledTimes(4);
});
