import assert from "node:assert/strict";
import { ORPCError, RPCSerializer } from "@orpc/client";
import { test } from "vitest";
import { createRpcClient, isSessionRevocationError } from "./client.js";

test("browser calls use the same-origin RPC endpoint and support cancellation", async () => {
  const controller = new AbortController();
  const client = createRpcClient({
    async fetch(url, init) {
      assert.equal(url, "/api/rpc/me");
      assert.equal(init.method, "POST");
      assert.equal(init.signal, controller.signal);
      assert.equal(new Headers(init.headers).has("cookie"), false);
      return Response.json(new RPCSerializer().serialize(null));
    },
  });
  assert.equal(await client.me(undefined, { signal: controller.signal }), null);
});

test("an unavailable transport is distinct from a signed-out viewer", async () => {
  const unavailable = new TypeError("offline");
  const client = createRpcClient({
    async fetch() {
      throw unavailable;
    },
  });
  await assert.rejects(
    () => client.me(),
    (error) => error === unavailable,
  );
});

test("only a session revocation RPC failure matches the recovery path", () => {
  assert(isSessionRevocationError(new ORPCError("SESSION_REVOCATION_FAILED")));
  assert(!isSessionRevocationError(new ORPCError("UNAUTHORIZED")));
  assert(!isSessionRevocationError({ code: "SESSION_REVOCATION_FAILED" }));
});
