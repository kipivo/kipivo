import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

export const RELAY_PORT = 3102;

function sendJson(res: ServerResponse, status: number, body: Record<string, unknown>) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

export function handleRelayRequest(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (req.method === "GET" && url.pathname === "/health") {
    sendJson(res, 200, { ok: true, service: "relay" });
    return;
  }
  sendJson(res, 404, { error: "NOT_FOUND" });
}

export function createRelayServer() {
  return createServer(handleRelayRequest);
}

export function resolveRelayConfig(env: NodeJS.ProcessEnv = process.env) {
  const host = env.HOST?.trim() || "127.0.0.1";
  const rawPort = env.PORT ?? env.RELAY_PORT ?? String(RELAY_PORT);
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid relay port: "${rawPort}"`);
  }
  return { host, port };
}
