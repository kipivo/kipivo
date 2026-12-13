import test from "node:test";
import assert from "node:assert/strict";
import { verifyMobilePairing, type MobileTicket } from "@kipivo/client";
import { parseMobilePairingQr, pairMobileWithHost } from "./pairing.js";

function relay() {
  const ticket = Promise.withResolvers<MobileTicket>();
  const second = Promise.withResolvers<string>();
  const abort = new AbortController();
  let stream: ReadableStreamDefaultController<Uint8Array>;
  let revoked = false;
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.origin, "https://example.org");
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer test-token");
    assert.equal(init?.redirect, "error");
    if (url.pathname === "/api/auth/devices" && init?.method === "POST")
      return Response.json({ ...JSON.parse(String(init.body)), deviceId: "host_desktop" });
    if (url.pathname === "/api/auth/devices/host_desktop" && init?.method === "DELETE") {
      revoked = true;
      return Response.json({ ok: true });
    }
    if (url.pathname === "/api/relay/stream/host_desktop")
      return new Response(
        new ReadableStream<Uint8Array>({
          start(c) {
            stream = c;
          },
        }),
      );
    assert.equal(url.pathname, "/api/relay/send");
    const reply = JSON.parse(String(init?.body));
    assert.equal(reply.phase, "xx_m2");
    assert.equal(reply.toDeviceId, "mobile_test");
    second.resolve(reply.ciphertextBase64);
    return Response.json({ ok: true });
  };
  const result = verifyMobilePairing({
    apiBaseUrl: "https://example.org",
    accessToken: "test-token",
    fetchImpl,
    signal: abort.signal,
    onTicket: ticket.resolve,
  });
  return {
    ticket: ticket.promise,
    result,
    abort,
    revoked: () => revoked,
    exchange: {
      async sendPairingMessage(phase: "xx_m1" | "xx_m3", ciphertextBase64: string) {
        const envelope = {
          v: 1,
          phase,
          ciphertextBase64,
          fromDeviceId: "mobile_test",
          toDeviceId: "host_desktop",
          envelopeId: "env_" + phase,
          sessionId: "session_mobile",
          sentAt: new Date().toISOString(),
        };
        const bytes = new TextEncoder().encode(
          ": connected\n\nevent: envelope\ndata: " + JSON.stringify(envelope) + "\n\n",
        );
        stream.enqueue(bytes.slice(0, 42));
        stream.enqueue(bytes.slice(42));
        return phase === "xx_m1" ? second.promise : null;
      },
      async sendReconnectMessage(): Promise<string> {
        throw Error("Not allowed");
      },
    },
  };
}
test(
  "desktop ticket pairs with Mobile, matches SAS and revokes temporary registration",
  { timeout: 5000 },
  async () => {
    const host = relay();
    const { uri, expiresAt } = await host.ticket;
    assert.ok(!uri.includes("test-token"));
    assert.equal(parseMobilePairingQr(uri, Date.parse(expiresAt) + 1).ok, false);
    const parsed = parseMobilePairingQr(uri);
    assert.ok(parsed.ok);
    const mobile = await pairMobileWithHost({
      deviceLabel: "Test phone",
      ticket: parsed.ticket,
      exchange: host.exchange,
    });
    assert.equal(await host.result, mobile.profile.sasCode);
    assert.match(mobile.profile.sasCode, /^\d{6}-[a-z]+-[a-z]+$/);
    assert.equal(host.revoked(), true);
  },
);
test(
  "closing the drawer cancels the pairing and revokes the device",
  { timeout: 5000 },
  async () => {
    const host = relay();
    await host.ticket;
    host.abort.abort();
    await assert.rejects(host.result, { name: "AbortError" });
    assert.equal(host.revoked(), true);
  },
);
