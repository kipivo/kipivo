import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { deploymentVersion } from "@kipivo/config/deployment";
import { readRelaySecret } from "@kipivo/config/env";
import { serviceListener } from "@kipivo/config/services";
import {
  relayMaxPayloadBytes,
  relaySubprotocol,
  relayTicketProtocolPrefix,
  verifyRelayTicket,
} from "@kipivo/protocol/relay";
import { WebSocket, WebSocketServer } from "ws";
import { createRelayHub } from "./hub.js";

const defaultHeartbeatIntervalMs = 30_000;
const defaultMaxWebClientsPerUser = 16;
const defaultMaxDaemonsPerUser = 16;
const defaultMaxPendingPerRoom = 128;
const defaultMaxUsedTickets = 10_000;

export type RelayServerOptions = {
  ticketSecret?: string;
  now?: () => number;
  heartbeatIntervalMs?: number;
  maxWebClientsPerUser?: number;
  maxDaemonsPerUser?: number;
  maxPendingPerRoom?: number;
  maxUsedTickets?: number;
};

function sendJson(res: ServerResponse, status: number, body: Record<string, unknown>) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

function rejectUpgrade(socket: Duplex, status: number, message: string) {
  socket.write(
    `HTTP/1.1 ${status} ${message}\r\nConnection: close\r\nCache-Control: no-store\r\n\r\n`,
  );
  socket.destroy();
}

function extractTicket(req: IncomingMessage): { token: string; subprotocol?: string } | null {
  const protocols = (req.headers["sec-websocket-protocol"] ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  const hasSubprotocol = protocols.includes(relaySubprotocol);
  const ticketProtocol = protocols.find((entry) => entry.startsWith(relayTicketProtocolPrefix));
  if (ticketProtocol) {
    const token = ticketProtocol.slice(relayTicketProtocolPrefix.length);
    if (!token) return null;
    return { token, subprotocol: hasSubprotocol ? relaySubprotocol : undefined };
  }

  const auth = req.headers.authorization?.trim();
  if (auth && /^Bearer\s+\S+$/i.test(auth)) {
    const token = auth.slice(auth.indexOf(" ") + 1).trim();
    return { token, subprotocol: hasSubprotocol ? relaySubprotocol : undefined };
  }
  return null;
}

function createTicketReplayCache(maxEntries: number) {
  const usedTickets = new Map<string, number>();

  function prune(currentMs: number) {
    for (const [jti, expMs] of usedTickets) {
      if (expMs <= currentMs) usedTickets.delete(jti);
    }
    while (usedTickets.size >= maxEntries) {
      const oldest = usedTickets.keys().next().value;
      if (!oldest) break;
      usedTickets.delete(oldest);
    }
  }

  return {
    hasSeen(jti: string, currentMs: number): boolean {
      prune(currentMs);
      return usedTickets.has(jti);
    },
    record(jti: string, expSeconds: number) {
      usedTickets.set(jti, expSeconds * 1000);
    },
  };
}

export function createRelayServer(options: RelayServerOptions = {}) {
  const now = options.now ?? Date.now;
  const ticketSecret = options.ticketSecret;
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? defaultHeartbeatIntervalMs;
  const replayCache = createTicketReplayCache(options.maxUsedTickets ?? defaultMaxUsedTickets);
  const hub = createRelayHub({
    now,
    maxWebClientsPerUser: options.maxWebClientsPerUser ?? defaultMaxWebClientsPerUser,
    maxDaemonsPerUser: options.maxDaemonsPerUser ?? defaultMaxDaemonsPerUser,
    maxPendingPerRoom: options.maxPendingPerRoom ?? defaultMaxPendingPerRoom,
  });
  const liveness = new WeakMap<WebSocket, boolean>();

  function trackSocketLiveness(ws: WebSocket) {
    const markAlive = () => {
      liveness.set(ws, true);
    };
    markAlive();
    // Protocol and payload errors belong to the offending connection.
    ws.on("error", () => {
      if (ws.readyState === WebSocket.OPEN) ws.terminate();
    });
    ws.on("pong", markAlive);
    ws.on("message", markAlive);
  }

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: relayMaxPayloadBytes,
    handleProtocols(protocols) {
      if (protocols.has(relaySubprotocol)) return relaySubprotocol;
      return false;
    },
  });

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (req.method === "GET" && url.pathname === "/health") {
      sendJson(res, 200, { ok: true, service: "relay", configured: Boolean(ticketSecret) });
      return;
    }
    if (req.method === "GET" && url.pathname === "/ready") {
      sendJson(res, ticketSecret ? 200 : 503, { ok: Boolean(ticketSecret) });
      return;
    }
    if (req.method === "GET" && url.pathname === "/version") {
      sendJson(res, 200, { version: deploymentVersion(process.env) });
      return;
    }
    sendJson(res, 404, { error: "NOT_FOUND" });
  });

  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname !== "/ws") {
      rejectUpgrade(socket, 404, "Not Found");
      return;
    }
    if (!ticketSecret) {
      rejectUpgrade(socket, 503, "Service Unavailable");
      return;
    }
    const extracted = extractTicket(req);
    if (!extracted) {
      rejectUpgrade(socket, 401, "Unauthorized");
      return;
    }
    void verifyRelayTicket(extracted.token, ticketSecret, now())
      .then((claims) => {
        if (!claims || replayCache.hasSeen(claims.jti, now())) {
          rejectUpgrade(socket, 401, "Unauthorized");
          return;
        }
        if (!hub.hasCapacity(claims)) {
          rejectUpgrade(socket, 429, "Too Many Requests");
          return;
        }
        replayCache.record(claims.jti, claims.exp);
        wss.handleUpgrade(req, socket, head, (ws) => {
          trackSocketLiveness(ws);
          hub.attachConnection(ws, claims);
        });
      })
      .catch(() => {
        rejectUpgrade(socket, 500, "Internal Server Error");
      });
  });

  const heartbeatTimer =
    heartbeatIntervalMs > 0
      ? setInterval(() => {
          for (const client of wss.clients) {
            if (client.readyState !== WebSocket.OPEN) continue;
            if (liveness.get(client) === false) {
              client.terminate();
              continue;
            }
            liveness.set(client, false);
            client.ping();
          }
        }, heartbeatIntervalMs)
      : undefined;
  heartbeatTimer?.unref();

  server.on("close", () => {
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    for (const client of wss.clients) client.terminate();
    wss.close();
  });

  return server;
}

export function resolveRelayConfig(env: NodeJS.ProcessEnv = process.env) {
  const { host, port } = serviceListener("relay", env);
  return { host, port, ticketSecret: readRelaySecret(env) };
}
