import { randomUUID } from "node:crypto";
import {
  relayClientMessageSchema,
  RelayErrorCode,
  type RelayClientMessage,
  type RelayDeviceSummary,
  type RelayServerMessage,
  type RelayTicketClaims,
} from "@kipivo/protocol/relay";
import { WebSocket, type RawData } from "ws";

const pendingRequestTtlMs = 5 * 60 * 1000;

export type RelayHubOptions = {
  now: () => number;
  maxWebClientsPerUser: number;
  maxDaemonsPerUser: number;
  maxPendingPerRoom: number;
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

type RelayPeer = {
  ws: WebSocket;
  userId: string;
  clientId: string;
  claims: RelayTicketClaims;
  room: UserRoom;
};

function sendWs(ws: WebSocket, message: RelayServerMessage) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(message));
  }
}

function listDevices(room: UserRoom): RelayDeviceSummary[] {
  return [...room.daemons.values()].map(({ deviceId, deviceName, connectedAt }) => ({
    deviceId,
    deviceName,
    connectedAt,
  }));
}

function broadcastDevices(room: UserRoom) {
  const devices = listDevices(room);
  for (const webWs of room.web.values()) {
    sendWs(webWs, { type: "devices", devices });
  }
}

function pruneExpiredPending(room: UserRoom, currentMs: number) {
  for (const [requestId, route] of room.pending) {
    if (route.expiresAt <= currentMs) room.pending.delete(requestId);
  }
}

function rawDataToText(data: RawData): string {
  if (typeof data === "string") return data;
  if (Array.isArray(data)) return Buffer.concat(data).toString("utf8");
  return Buffer.from(data as ArrayBuffer).toString("utf8");
}

function parseClientMessage(raw: RawData): RelayClientMessage | null {
  try {
    const parsed = relayClientMessageSchema.safeParse(JSON.parse(rawDataToText(raw)));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function createRelayHub(options: RelayHubOptions) {
  const { now, maxWebClientsPerUser, maxDaemonsPerUser, maxPendingPerRoom } = options;
  const rooms = new Map<string, UserRoom>();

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

  function hasCapacity(claims: RelayTicketClaims): boolean {
    const room = rooms.get(claims.sub);
    if (!room) return true;
    if (claims.role === "daemon") {
      if (claims.deviceId && room.daemons.has(claims.deviceId)) return true;
      return room.daemons.size < maxDaemonsPerUser;
    }
    return room.web.size < maxWebClientsPerUser;
  }

  function forwardToDaemon(
    peer: RelayPeer,
    message: Extract<RelayClientMessage, { type: "forward" }>,
    currentMs: number,
  ) {
    if (peer.claims.role !== "web") {
      sendWs(peer.ws, {
        type: "error",
        code: RelayErrorCode.Forbidden,
        requestId: message.requestId,
      });
      return;
    }
    if (!peer.room.pending.has(message.requestId) && peer.room.pending.size >= maxPendingPerRoom) {
      sendWs(peer.ws, {
        type: "error",
        code: RelayErrorCode.RateLimited,
        requestId: message.requestId,
      });
      return;
    }
    const target = peer.room.daemons.get(message.deviceId);
    if (!target || target.ws.readyState !== WebSocket.OPEN) {
      sendWs(peer.ws, {
        type: "error",
        code: RelayErrorCode.DeviceOffline,
        requestId: message.requestId,
      });
      return;
    }
    peer.room.pending.set(message.requestId, {
      clientId: peer.clientId,
      deviceId: message.deviceId,
      expiresAt: currentMs + pendingRequestTtlMs,
    });
    sendWs(target.ws, {
      type: "forward",
      requestId: message.requestId,
      fromClientId: peer.clientId,
      payload: message.payload,
    });
  }

  function replyToWebClient(
    peer: RelayPeer,
    message: Extract<RelayClientMessage, { type: "reply" }>,
  ) {
    const { deviceId } = peer.claims;
    if (peer.claims.role !== "daemon" || !deviceId) {
      sendWs(peer.ws, {
        type: "error",
        code: RelayErrorCode.Forbidden,
        requestId: message.requestId,
      });
      return;
    }
    const route = peer.room.pending.get(message.requestId);
    if (!route || route.deviceId !== deviceId) return;
    peer.room.pending.delete(message.requestId);
    const targetWeb = peer.room.web.get(route.clientId);
    if (targetWeb) {
      sendWs(targetWeb, {
        type: "reply",
        requestId: message.requestId,
        deviceId,
        payload: message.payload,
      });
    }
  }

  function broadcastDaemonEvent(
    peer: RelayPeer,
    message: Extract<RelayClientMessage, { type: "event" }>,
  ) {
    const { deviceId } = peer.claims;
    if (peer.claims.role !== "daemon" || !deviceId) {
      sendWs(peer.ws, { type: "error", code: RelayErrorCode.Forbidden });
      return;
    }
    for (const webWs of peer.room.web.values()) {
      sendWs(webWs, {
        type: "event",
        deviceId,
        event: message.event,
        payload: message.payload,
      });
    }
  }

  function handlePeerMessage(peer: RelayPeer, raw: RawData) {
    const currentMs = now();
    pruneExpiredPending(peer.room, currentMs);

    const message = parseClientMessage(raw);
    if (!message) {
      sendWs(peer.ws, { type: "error", code: RelayErrorCode.InvalidMessage });
      return;
    }

    switch (message.type) {
      case "ping":
        sendWs(peer.ws, { type: "pong" });
        return;
      case "list_devices":
        if (peer.claims.role !== "web") {
          sendWs(peer.ws, { type: "error", code: RelayErrorCode.Forbidden });
          return;
        }
        sendWs(peer.ws, { type: "devices", devices: listDevices(peer.room) });
        return;
      case "forward":
        forwardToDaemon(peer, message, currentMs);
        return;
      case "reply":
        replyToWebClient(peer, message);
        return;
      case "event":
        broadcastDaemonEvent(peer, message);
        return;
    }
  }

  function attachDaemon(peer: RelayPeer) {
    const deviceId = peer.claims.deviceId!;
    const deviceName = peer.claims.deviceName ?? deviceId;
    const existing = peer.room.daemons.get(deviceId);
    if (existing && existing.ws !== peer.ws) {
      existing.ws.close(4000, "Superseded by a newer connection");
    }
    peer.room.daemons.set(deviceId, {
      ws: peer.ws,
      deviceId,
      deviceName,
      connectedAt: now(),
    });
    sendWs(peer.ws, { type: "ready", userId: peer.userId, role: "daemon", deviceId });
    broadcastDevices(peer.room);

    peer.ws.on("message", (raw) => {
      handlePeerMessage(peer, raw);
    });
    peer.ws.on("close", () => {
      if (peer.room.daemons.get(deviceId)?.ws === peer.ws) {
        peer.room.daemons.delete(deviceId);
        for (const [requestId, route] of peer.room.pending) {
          if (route.deviceId === deviceId) peer.room.pending.delete(requestId);
        }
        broadcastDevices(peer.room);
      }
      cleanupRoom(peer.userId);
    });
  }

  function attachWebClient(peer: RelayPeer) {
    peer.room.web.set(peer.clientId, peer.ws);
    sendWs(peer.ws, {
      type: "ready",
      userId: peer.userId,
      role: "web",
      devices: listDevices(peer.room),
    });

    peer.ws.on("message", (raw) => {
      handlePeerMessage(peer, raw);
    });
    peer.ws.on("close", () => {
      peer.room.web.delete(peer.clientId);
      for (const [requestId, route] of peer.room.pending) {
        if (route.clientId === peer.clientId) peer.room.pending.delete(requestId);
      }
      cleanupRoom(peer.userId);
    });
  }

  function attachConnection(ws: WebSocket, claims: RelayTicketClaims) {
    const peer: RelayPeer = {
      ws,
      userId: claims.sub,
      clientId: randomUUID(),
      claims,
      room: getOrCreateRoom(claims.sub),
    };
    if (claims.role === "daemon") {
      attachDaemon(peer);
      return;
    }
    attachWebClient(peer);
  }

  return { hasCapacity, attachConnection };
}
