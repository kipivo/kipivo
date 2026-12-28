import assert from "node:assert/strict";
import { test } from "vitest";
import {
  relayClientMessageSchema,
  relayServerMessageSchema,
  signRelayTicket,
  verifyRelayTicket,
  type RelayTicketClaims,
} from "./relay.js";

const secret = "test-relay-secret-with-more-than-32-characters";

test("signs and verifies web and daemon relay tickets", async () => {
  const now = 1_700_000_000;
  const claims: RelayTicketClaims = {
    v: 1,
    jti: "00000000-0000-4000-8000-000000000001",
    sub: "user_123",
    role: "daemon",
    deviceId: "macbook-pro",
    deviceName: "MacBook Pro",
    iat: now,
    exp: now + 60,
  };
  const token = await signRelayTicket(claims, secret);
  assert.deepEqual(await verifyRelayTicket(token, secret, (now + 30) * 1000), claims);
  assert.equal(await verifyRelayTicket(token, secret, (now + 60) * 1000), null);
  assert.equal(await verifyRelayTicket(token, secret + "x", (now + 10) * 1000), null);
  assert.equal(await verifyRelayTicket(token.slice(0, -2) + "aa", secret, (now + 10) * 1000), null);
});

test("rejects malformed daemon claims and validates relay messages", async () => {
  const now = 1_700_000_000;
  await assert.rejects(() =>
    signRelayTicket(
      {
        v: 1,
        jti: "00000000-0000-4000-8000-000000000002",
        sub: "user_123",
        role: "daemon",
        iat: now,
        exp: now + 60,
      },
      secret,
    ),
  );

  const forward = relayClientMessageSchema.parse({
    type: "forward",
    requestId: "00000000-0000-4000-8000-000000000003",
    deviceId: "macbook-pro",
    payload: { type: "sync", cursor: null },
  });
  assert.equal(forward.type, "forward");

  const ready = relayServerMessageSchema.parse({
    type: "ready",
    userId: "user_123",
    role: "web",
    devices: [{ deviceId: "macbook-pro", deviceName: "MacBook Pro", connectedAt: now * 1000 }],
  });
  assert.equal(ready.type, "ready");
});
