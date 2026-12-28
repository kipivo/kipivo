import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { deploymentVersion } from "@kipivo/config/deployment";
import {
  RelayErrorCode,
  relayMaxPayloadBytes,
  relaySubprotocol,
  relayTicketProtocolPrefix,
  signRelayTicket,
  type RelayRole,
  type RelayServerMessage,
} from "@kipivo/protocol/relay";
import { test, type TestContext } from "vitest";
import { WebSocket } from "ws";
import { type RelayServerOptions, resolveRelayConfig } from "./server.js";

const secret = "relay-test-ticket-secret-must-be-32-chars-minimum";

async function startServer(
  onTestFinished: TestContext["onTestFinished"],
  options: RelayServerOptions = {},
) {
  const server = fork(new URL("../scripts/test-server.ts", import.meta.url), {
    execPath: "bun",
    execArgv: ["--no-env-file"],
    serialization: "json",
    env: { PATH: process.env.PATH },
  });
  const exited = once(server, "exit");
  onTestFinished(async () => {
    if (server.connected) server.disconnect();
    const [code] = await exited;
    assert.equal(code, 0);
  });
  const ready = once(server, "message");
  server.send(options);
  const [port] = await Promise.race([
    ready,
    exited.then(() => {
      throw new Error("Bun relay exited before listening");
    }),
  ]);
  assert(Number.isInteger(port) && port > 0);
  return {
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
  const unconfigured = await startServer(onTestFinished);

  const health = await fetch(`${unconfigured.httpBase}/health`);
  assert.equal(health.status, 200);
  assert.equal(health.headers.get("cache-control"), "no-store");
  assert.deepEqual(await health.json(), { ok: true, service: "relay", configured: false });

  const unready = await fetch(unconfigured.httpBase + "/ready");
  assert.equal(unready.status, 503);
  assert.deepEqual(await unready.json(), { ok: false });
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
  const { httpBase, wsUrl } = await startServer(onTestFinished, { ticketSecret: secret });

  const health = await fetch(`${httpBase}/health`);
  assert.deepEqual(await health.json(), { ok: true, service: "relay", configured: true });
  assert.equal((await fetch(httpBase + "/ready")).status, 200);
  const version = await fetch(httpBase + "/version");
  assert.equal(version.headers.get("cache-control"), "no-store");
  assert.deepEqual(await version.json(), { version: deploymentVersion(process.env) });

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
  assert.equal(webA.protocol, relaySubprotocol);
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
    code: RelayErrorCode.DeviceOffline,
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
  assert.throws(
    () => resolveRelayConfig({ RELAY_TICKET_SECRET: "short" }),
    /RELAY_TICKET_SECRET.*at least 32/,
  );
});

test("a local relay URL sets the listener and a hosted deployment respects PORT", () => {
  assert.deepEqual(resolveRelayConfig({ RELAY_URL: "  " }), resolveRelayConfig({}));
  assert.equal(resolveRelayConfig({ RELAY_URL: "", RELAY_PORT: "4152" }).port, 4152);
  assert.equal(resolveRelayConfig({ RELAY_URL: "ws://127.0.0.1:4102" }).port, 4102);
  assert.deepEqual(resolveRelayConfig({ RELAY_URL: "ws://[::1]:4102" }), {
    host: "::1",
    port: 4102,
    ticketSecret: undefined,
  });
  assert.equal(resolveRelayConfig({ RELAY_PORT: "4152" }).port, 4152);
  assert.equal(
    resolveRelayConfig({ RELAY_URL: "wss://relay.example.com", PORT: "9001" }).port,
    9001,
  );
  assert.throws(() => resolveRelayConfig({ RELAY_URL: "ws://relay.example.com" }), /RELAY_URL/);
});

test("enforces room connection and pending request limits and evicts unresponsive zombie sockets", async ({
  onTestFinished,
}) => {
  const { wsUrl } = await startServer(onTestFinished, {
    ticketSecret: secret,
    heartbeatIntervalMs: 40,
    maxWebClientsPerUser: 1,
    maxDaemonsPerUser: 1,
    maxPendingPerRoom: 1,
  });
  const webTicket1 = await issueTicket({ sub: "user-cap", role: "web" });
  const web1 = new WebSocket(wsUrl, [
    relaySubprotocol,
    `${relayTicketProtocolPrefix}${webTicket1}`,
  ]);
  onTestFinished(() => web1.terminate());
  await nextMessage(web1);

  // Second web connection beyond maxWebClientsPerUser is rejected with 429.
  const webTicket2 = await issueTicket({ sub: "user-cap", role: "web" });
  const status429 = await new Promise<number>((resolve) => {
    const ws = new WebSocket(wsUrl, [
      relaySubprotocol,
      `${relayTicketProtocolPrefix}${webTicket2}`,
    ]);
    ws.once("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
  });
  assert.equal(status429, 429);

  // Connect daemon and suppress automatic pong replies to simulate a dead zombie socket.
  const daemonTicket = await issueTicket({
    sub: "user-cap",
    role: "daemon",
    deviceId: "dev-1",
    deviceName: "Laptop",
  });
  const onlineNotice = nextMessage(web1);
  const daemon = new WebSocket(wsUrl, [relaySubprotocol], {
    headers: { Authorization: `Bearer ${daemonTicket}` },
    autoPong: false,
  });
  onTestFinished(() => daemon.terminate());
  await nextMessage(daemon);
  const online = await onlineNotice;
  assert.equal(online.type, "devices");
  assert.equal(online.devices.length, 1);

  // Fill the 1-slot pending queue, then verify the second concurrent forward returns RATE_LIMITED.
  const firstForward = nextMessage(daemon);
  web1.send(
    JSON.stringify({
      type: "forward",
      requestId: randomUUID(),
      deviceId: "dev-1",
      payload: { step: 1 },
    }),
  );
  await firstForward;

  const rateLimited = nextMessage(web1);
  const blockedId = randomUUID();
  web1.send(
    JSON.stringify({
      type: "forward",
      requestId: blockedId,
      deviceId: "dev-1",
      payload: { step: 2 },
    }),
  );
  assert.deepEqual(await rateLimited, {
    type: "error",
    code: RelayErrorCode.RateLimited,
    requestId: blockedId,
  });

  // Because autoPong is false, the heartbeat timer terminates the zombie daemon and notifies web1.
  const offline = await nextMessage(web1);
  assert.deepEqual(offline, { type: "devices", devices: [] });
});

test("a message over the payload limit closes only its connection", async ({ onTestFinished }) => {
  const { httpBase, wsUrl } = await startServer(onTestFinished, { ticketSecret: secret });
  const ticket = await issueTicket({ sub: "user-size", role: "web" });
  const ws = new WebSocket(wsUrl, [relaySubprotocol, relayTicketProtocolPrefix + ticket]);
  onTestFinished(() => ws.terminate());
  await nextMessage(ws);
  const closed = once(ws, "close");
  ws.send("x".repeat(relayMaxPayloadBytes + 1));
  assert.equal((await closed)[0], 1009);
  assert.equal((await fetch(httpBase + "/health")).status, 200);
});
