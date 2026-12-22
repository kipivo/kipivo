import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import {
  relayClientMessageSchema,
  relayMaxPayloadBytes,
  relaySubprotocol,
  relayTicketProtocolPrefix,
  verifyRelayTicket,
  type RelayDeviceSummary,
  type RelayServerMessage,
  type RelayTicketClaims,
} from "@kipivo/protocol/relay";
import { WebSocket, WebSocketServer, type RawData } from "ws";

export const RELAY_PORT = 3102;
const pendingRequestTtlMs = 5 * 60 * 1000;

export type RelayServerOptions = {
  ticketSecret?: string;
  now?: () => number;
};

type DaemonConnection = {
  ws: WebSocket;
  deviceId: string;
  deviceName: string;
  connectedAt: number;
};

type PendingRoute = {
  clientId: string;
  deviceId: string;
  expiresAt: number;
};

type UserRoom = {
  web: Map<string, WebSocket>;
  daemons: Map<string, DaemonConnection>;
  pending: Map<string, PendingRoute>;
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

function sendWs(ws: WebSocket, message: RelayServerMessage) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(message));
  }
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

function listDevices(room: UserRoom): RelayDeviceSummary[] {
  return [...room.daemons.values()].map(({ deviceId, deviceName, connectedAt }) => ({
    deviceId,
    deviceName,
    connectedAt,
  }));
}

function rawDataToText(data: RawData): string {
  if (typeof data === "string") return data;
  if (Array.isArray(data)) return Buffer.concat(data).toString("utf8");
  return Buffer.from(data as ArrayBuffer).toString("utf8");
}

export function createRelayServer(options: RelayServerOptions = {}) {
  const now = options.now ?? Date.now;
  const ticketSecret = options.ticketSecret;
  const rooms = new Map<string, UserRoom>();
  const usedTickets = new Map<string, number>();

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: relayMaxPayloadBytes,
    handleProtocols(protocols) {
      if (protocols.has(relaySubprotocol)) return relaySubprotocol;
      return false;
    },
  });

  function pruneUsedTickets(currentMs: number) {
    for (const [jti, expMs] of usedTickets) {
      if (expMs <= currentMs) usedTickets.delete(jti);
    }
  }

  function getOrCreateRoom(userId: string): UserRoom {
    let room = rooms.get(userId);
    if (!room) {
      room = { web: new Map(), daemons: new Map(), pending: new Map() };
      rooms.set(userId, room);
    }
    return room;
  }

  function cleanupRoom(userId: string) {
    const room = rooms.get(userId);
    if (room && room.web.size === 0 && room.daemons.size === 0) {
      rooms.delete(userId);
    }
  }

  function prunePending(room: UserRoom, currentMs: number) {
    for (const [requestId, route] of room.pending) {
      if (route.expiresAt <= currentMs) room.pending.delete(requestId);
    }
  }

  function broadcastDevices(room: UserRoom) {
    const devices = listDevices(room);
    for (const webWs of room.web.values()) {
      sendWs(webWs, { type: "devices", devices });
    }
  }

  function attachConnection(ws: WebSocket, claims: RelayTicketClaims) {
    const userId = claims.sub;
    const room = getOrCreateRoom(userId);
    const clientId = randomUUID();

    if (claims.role === "daemon") {
      const deviceId = claims.deviceId!;
      const deviceName = claims.deviceName ?? deviceId;
      const existing = room.daemons.get(deviceId);
      if (existing && existing.ws !== ws) {
        existing.ws.close(4000, "Superseded by a newer connection");
      }
      const entry: DaemonConnection = {
        ws,
        deviceId,
        deviceName,
        connectedAt: now(),
      };
      room.daemons.set(deviceId, entry);
      sendWs(ws, { type: "ready", userId, role: "daemon", deviceId });
      broadcastDevices(room);

      ws.on("message", (raw) => {
        handleMessage(ws, room, claims, clientId, raw);
      });
      ws.on("close", () => {
        if (room.daemons.get(deviceId)?.ws === ws) {
          room.daemons.delete(deviceId);
          for (const [requestId, route] of room.pending) {
            if (route.deviceId === deviceId) room.pending.delete(requestId);
          }
          broadcastDevices(room);
        }
        cleanupRoom(userId);
      });
      return;
    }

    room.web.set(clientId, ws);
    sendWs(ws, { type: "ready", userId, role: "web", devices: listDevices(room) });

    ws.on("message", (raw) => {
      handleMessage(ws, room, claims, clientId, raw);
    });
    ws.on("close", () => {
      room.web.delete(clientId);
      for (const [requestId, route] of room.pending) {
        if (route.clientId === clientId) room.pending.delete(requestId);
      }
      cleanupRoom(userId);
    });
  }

  function handleMessage(
    ws: WebSocket,
    room: UserRoom,
    claims: RelayTicketClaims,
    clientId: string,
    raw: RawData,
  ) {
    const currentMs = now();
    prunePending(room, currentMs);

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawDataToText(raw));
    } catch {
      sendWs(ws, { type: "error", code: "INVALID_MESSAGE" });
      return;
    }
    const parsed = relayClientMessageSchema.safeParse(parsedJson);
    if (!parsed.success) {
      sendWs(ws, { type: "error", code: "INVALID_MESSAGE" });
      return;
    }
    const message = parsed.data;

    if (message.type === "ping") {
      sendWs(ws, { type: "pong" });
      return;
    }

    if (message.type === "list_devices") {
      if (claims.role !== "web") {
        sendWs(ws, { type: "error", code: "FORBIDDEN" });
        return;
      }
      sendWs(ws, { type: "devices", devices: listDevices(room) });
      return;
    }

    if (message.type === "forward") {
      if (claims.role !== "web") {
        sendWs(ws, { type: "error", code: "FORBIDDEN", requestId: message.requestId });
        return;
      }
      const target = room.daemons.get(message.deviceId);
      if (!target || target.ws.readyState !== WebSocket.OPEN) {
        sendWs(ws, { type: "error", code: "DEVICE_OFFLINE", requestId: message.requestId });
        return;
      }
      room.pending.set(message.requestId, {
        clientId,
        deviceId: message.deviceId,
        expiresAt: currentMs + pendingRequestTtlMs,
      });
      sendWs(target.ws, {
        type: "forward",
        requestId: message.requestId,
        fromClientId: clientId,
        payload: message.payload,
      });
      return;
    }

    if (message.type === "reply") {
      if (claims.role !== "daemon" || !claims.deviceId) {
        sendWs(ws, { type: "error", code: "FORBIDDEN", requestId: message.requestId });
        return;
      }
      const route = room.pending.get(message.requestId);
      if (!route || route.deviceId !== claims.deviceId) return;
      room.pending.delete(message.requestId);
      const targetWeb = room.web.get(route.clientId);
      if (targetWeb) {
        sendWs(targetWeb, {
          type: "reply",
          requestId: message.requestId,
          deviceId: claims.deviceId,
          payload: message.payload,
        });
      }
      return;
    }

    if (message.type === "event") {
      if (claims.role !== "daemon" || !claims.deviceId) {
        sendWs(ws, { type: "error", code: "FORBIDDEN" });
        return;
      }
      for (const webWs of room.web.values()) {
        sendWs(webWs, {
          type: "event",
          deviceId: claims.deviceId,
          event: message.event,
          payload: message.payload,
        });
      }
    }
  }

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (req.method === "GET" && url.pathname === "/health") {
      sendJson(res, 200, { ok: true, service: "relay", configured: Boolean(ticketSecret) });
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
        if (!claims) {
          rejectUpgrade(socket, 401, "Unauthorized");
          return;
        }
        const currentMs = now();
        pruneUsedTickets(currentMs);
        if (usedTickets.has(claims.jti)) {
          rejectUpgrade(socket, 401, "Unauthorized");
          return;
        }
        usedTickets.set(claims.jti, claims.exp * 1000);
        wss.handleUpgrade(req, socket, head, (ws) => {
          attachConnection(ws, claims);
        });
      })
      .catch(() => {
        rejectUpgrade(socket, 500, "Internal Server Error");
      });
  });

  server.on("close", () => {
    for (const client of wss.clients) client.terminate();
    wss.close();
  });

  return server;
}

export function resolveRelayConfig(env: NodeJS.ProcessEnv = process.env) {
  const host = env.HOST?.trim() || "127.0.0.1";
  const rawPort = env.PORT ?? env.RELAY_PORT ?? String(RELAY_PORT);
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid relay port: "${rawPort}"`);
  }
  const rawSecret = env.RELAY_TICKET_SECRET?.trim();
  if (rawSecret && rawSecret.length < 32) {
    throw new Error("RELAY_TICKET_SECRET must be at least 32 characters.");
  }
  return { host, port, ticketSecret: rawSecret || undefined };
}
