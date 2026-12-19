import assert from "node:assert/strict";
import test from "node:test";
import { proxyToApi } from "./api-proxy.server.ts";

const publicOrigin = "https://app.example.com";
const upstream = "https://api.example.com";
const route = "/api/auth/sign-in/email?remember=true";

test("forwards the browser origin and cookies to the configured API only", async (t) => {
  const previous = process.env.API_UPSTREAM_URL;
  process.env.API_UPSTREAM_URL = upstream + "/";
  t.after(() => {
    if (previous === undefined) delete process.env.API_UPSTREAM_URL;
    else process.env.API_UPSTREAM_URL = previous;
  });

  const cookies = ["session=example; HttpOnly; Secure", "other=; Max-Age=0"] as const;
  const response = new Response("ok", {
    headers: [
      ["set-cookie", cookies[0]],
      ["set-cookie", cookies[1]],
      ["content-encoding", "gzip"],
      ["content-length", "200"],
    ],
  });
  const send = t.mock.method(globalThis, "fetch", async () => response);
  const request = new Request(publicOrigin + route, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: publicOrigin,
      cookie: "session=example",
      "x-forwarded-host": "other.example",
      forwarded: "host=other.example",
    },
    body: "{}",
  });
  const received = await proxyToApi(request);

  assert.equal(send.mock.callCount(), 1);
  const [target, init] = send.mock.calls[0]!.arguments;
  assert.equal(target, upstream + route);
  assert.equal(init?.redirect, "manual");
  const sent = new Request(target, init);
  assert.equal(sent.method, "POST");
  assert.equal(sent.headers.get("cookie"), "session=example");
  assert.equal(sent.headers.get("origin"), publicOrigin);
  assert.equal(sent.headers.has("x-forwarded-host"), false);
  assert.equal(sent.headers.has("forwarded"), false);
  assert.equal(await sent.text(), "{}");
  assert.deepEqual(received.headers.getSetCookie(), cookies);
  assert.equal(received.headers.get("cache-control"), "no-store");
  assert.equal(received.headers.has("content-length"), false);
  assert.equal(received.headers.has("content-encoding"), false);
  assert.equal(await received.text(), "ok");
});

test("reports a gateway failure without disclosing the internal address", async (t) => {
  t.mock.method(globalThis, "fetch", async () => {
    throw new Error("private API address");
  });
  const received = await proxyToApi(new Request(publicOrigin + "/api/health"));
  assert.equal(received.status, 502);
  assert.deepEqual(await received.json(), { error: "API_UNAVAILABLE" });
});
