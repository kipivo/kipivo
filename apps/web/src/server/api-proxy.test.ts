import assert from "node:assert/strict";
import { beforeEach, expect, test, vi } from "vitest";
import { proxyToApi } from "./api-proxy.server.ts";

const publicOrigin = "https://app.example.com";
const upstream = "https://api.example.com";
const route = "/api/auth/sign-in/email?remember=true";

beforeEach(() => {
  vi.stubEnv("API_UPSTREAM_URL", undefined);
  vi.stubEnv("WEB_TRUSTED_PROXY_IPS", undefined);
});

test("forwards the browser origin and cookies to the configured API only", async () => {
  vi.stubEnv("API_UPSTREAM_URL", upstream + "/");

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
