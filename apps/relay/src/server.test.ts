import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import {
  relaySubprotocol,
  relayTicketProtocolPrefix,
  signRelayTicket,
  type RelayRole,
  type RelayServerMessage,
} from "@kipivo/protocol/relay";
import { test } from "vitest";
import { WebSocket } from "ws";
import { createRelayServer, resolveRelayConfig } from "./server.js";

const secret = "relay-test-ticket-secret-must-be-32-chars-minimum";

async function startServer(ticketSecret?: string) {
  const server = createRelayServer({ ticketSecret });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    server,
    httpBase: `http://127.0.0.1:${port}`,
    wsUrl: `ws://127.0.0.1:${port}/ws`,
  };
}

function nextMessage(ws: WebSocket): Promise<RelayServerMessage> {
  return new Promise((resolve, reject) => {
    const onMessage = (data: WebSocket.RawData) => {
      cleanup();
      resolve(JSON.parse(String(data)) as RelayServerMessage);
    };
    const onClose = () => {
      cleanup();
      reject(new Error("WebSocket closed before receiving message"));
    };
    const onError = (err: Error) => {
      cleanup();
      reject(err);
    };
    const cleanup = () => {
      ws.off("message", onMessage);
      ws.off("close", onClose);
      ws.off("error", onError);
    };
    ws.on("message", onMessage);
    ws.on("close", onClose);
    ws.on("error", onError);
  });
}

async function issueTicket(input: {
  sub: string;
  role: RelayRole;
  deviceId?: string;
  deviceName?: string;
}) {
  const iat = Math.floor(Date.now() / 1000);
  return signRelayTicket(
    {
      v: 1,
      jti: randomUUID(),
      sub: input.sub,
      role: input.role,
      deviceId: input.deviceId,
      deviceName: input.deviceName,
      iat,
      exp: iat + 60,
    },
    secret,
  );
}

test("serves /health and rejects /ws without a configured secret or valid ticket", async ({
  onTestFinished,
}) => {
  const unconfigured = await startServer();
  onTestFinished(() => new Promise<void>((resolve) => unconfigured.server.close(() => resolve())));

  const health = await fetch(`${unconfigured.httpBase}/health`);
  assert.equal(health.status, 200);
  assert.equal(health.headers.get("cache-control"), "no-store");
  assert.deepEqual(await health.json(), { ok: true, service: "relay", configured: false });

  const missing = await fetch(`${unconfigured.httpBase}/unknown`);
  assert.equal(missing.status, 404);

  const status503 = await new Promise<number>((resolve) => {
    const ws = new WebSocket(unconfigured.wsUrl);
    ws.once("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
  });
  assert.equal(status503, 503);
});

test("enforces one-time ticket auth, per-user isolation, and web-to-daemon routing", async ({
  onTestFinished,
}) => {
  const { server, httpBase, wsUrl } = await startServer(secret);
  onTestFinished(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const health = await fetch(`${httpBase}/health`);
  assert.deepEqual(await health.json(), { ok: true, service: "relay", configured: true });

  // Missing ticket is rejected with 401.
  const noTicketStatus = await new Promise<number>((resolve) => {
    const ws = new WebSocket(wsUrl);
    ws.once("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
  });
  assert.equal(noTicketStatus, 401);

  // Connect web client for user-a using Sec-WebSocket-Protocol (no token in URL).
  const webTicket = await issueTicket({ sub: "user-a", role: "web" });
  const webA = new WebSocket(wsUrl, [relaySubprotocol, `${relayTicketProtocolPrefix}${webTicket}`]);
  onTestFinished(() => webA.terminate());
  const webReady = await nextMessage(webA);
  assert.deepEqual(webReady, { type: "ready", userId: "user-a", role: "web", devices: [] });

  // Replaying the exact same ticket is rejected with 401.
  const replayStatus = await new Promise<number>((resolve) => {
    const ws = new WebSocket(wsUrl, [relaySubprotocol, `${relayTicketProtocolPrefix}${webTicket}`]);
    ws.once("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
  });
  assert.equal(replayStatus, 401);

  // Connect daemon for user-a using Bearer header.
  const daemonTicket = await issueTicket({
    sub: "user-a",
    role: "daemon",
    deviceId: "macbook-1",
    deviceName: "Work MacBook",
  });
  const devicesPromise = nextMessage(webA);
  const daemonA = new WebSocket(wsUrl, [relaySubprotocol], {
    headers: { Authorization: `Bearer ${daemonTicket}` },
  });
  onTestFinished(() => daemonA.terminate());
  const daemonReady = await nextMessage(daemonA);
  assert.deepEqual(daemonReady, {
    type: "ready",
    userId: "user-a",
    role: "daemon",
    deviceId: "macbook-1",
  });
  const devicesMsg = await devicesPromise;
  assert.equal(devicesMsg.type, "devices");
  assert.equal(devicesMsg.devices.length, 1);
  assert.equal(devicesMsg.devices[0]?.deviceId, "macbook-1");

  // Forward request from webA -> daemonA -> reply back to webA.
  const requestId = randomUUID();
  const daemonRecv = nextMessage(daemonA);
  webA.send(
    JSON.stringify({
      type: "forward",
      requestId,
      deviceId: "macbook-1",
      payload: { type: "sync", cursor: null },
    }),
  );
  const forwarded = await daemonRecv;
  assert.equal(forwarded.type, "forward");
  assert.equal(forwarded.requestId, requestId);
  assert.deepEqual(forwarded.payload, { type: "sync", cursor: null });

  const webRecv = nextMessage(webA);
  daemonA.send(
    JSON.stringify({
      type: "reply",
      requestId,
      payload: { type: "snapshot", tasks: [] },
    }),
  );
  assert.deepEqual(await webRecv, {
    type: "reply",
    requestId,
    deviceId: "macbook-1",
    payload: { type: "snapshot", tasks: [] },
  });

  // Daemon event broadcasts to user-a's web client.
  const eventRecv = nextMessage(webA);
  daemonA.send(JSON.stringify({ type: "event", event: "task.updated", payload: { id: "t1" } }));
  assert.deepEqual(await eventRecv, {
    type: "event",
    deviceId: "macbook-1",
    event: "task.updated",
    payload: { id: "t1" },
  });

  // Another user (user-b) cannot see or forward to user-a's daemon.
  const webBTicket = await issueTicket({ sub: "user-b", role: "web" });
  const webB = new WebSocket(wsUrl, [
    relaySubprotocol,
    `${relayTicketProtocolPrefix}${webBTicket}`,
  ]);
  onTestFinished(() => webB.terminate());
  assert.deepEqual(await nextMessage(webB), {
    type: "ready",
    userId: "user-b",
    role: "web",
    devices: [],
  });
  const crossUserId = randomUUID();
  const crossUserRecv = nextMessage(webB);
  webB.send(
    JSON.stringify({
      type: "forward",
      requestId: crossUserId,
      deviceId: "macbook-1",
      payload: { type: "sync", cursor: null },
    }),
  );
  assert.deepEqual(await crossUserRecv, {
    type: "error",
    code: "DEVICE_OFFLINE",
    requestId: crossUserId,
  });
});

test("resolves host, port, and optional ticket secret from environment", () => {
  assert.deepEqual(resolveRelayConfig({}), {
    host: "127.0.0.1",
    port: 3102,
    ticketSecret: undefined,
  });
  assert.deepEqual(resolveRelayConfig({ HOST: "::", PORT: "8080", RELAY_TICKET_SECRET: secret }), {
    host: "::",
    port: 8080,
    ticketSecret: secret,
  });
  assert.throws(() => resolveRelayConfig({ PORT: "0" }), /Invalid relay port/);
  assert.throws(() => resolveRelayConfig({ RELAY_TICKET_SECRET: "short" }), /at least 32/);
});
