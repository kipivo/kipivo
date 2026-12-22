import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { unlinkSync } from "node:fs";
import { chmod, lstat, rename, unlink, writeFile } from "node:fs/promises";
import { createConnection, createServer, type Socket } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { requestSchema, responseSchema, type Action, type Response } from "@kipivo/protocol/tasks";
import { location, readKey, reserveLaunch, socketName, startupMs } from "./endpoint.js";

export { prepareDirectory } from "./endpoint.js";

export async function hasEndpoint(profile: string) {
  return Boolean(await readKey(profile));
}

const maxRequest = 256 * 1024;
const maxResponse = 2 * 1024 * 1024;

// Exactly one line in each direction. Never interpret part of a broken response.
function read(socket: Socket, limit: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const parts: Buffer[] = [];
    let size = 0;
    socket.once("error", reject);
    socket.once("close", () => reject(new Error("Disconnected")));
    socket.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) return socket.destroy();
      parts.push(chunk);
      const newline = chunk.indexOf(10);
      if (newline === -1) return;
      socket.pause();
      if (newline !== chunk.length - 1) return socket.destroy();
      try {
        resolve(JSON.parse(Buffer.concat(parts).toString("utf8")));
      } catch {
        socket.destroy();
      }
    });
  });
}

async function clearSocket(path: string) {
  if (process.platform === "win32") return;
  const old = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (old) {
    if (!old.isSocket()) throw new Error("Unexpected task endpoint");
    await unlink(path);
  }
}

// Only the exclusive task store owner may bind or remove the endpoint.
export async function clearOrphan(profile: string) {
  const key = await readKey(profile);
  if (!key) return;
  await clearSocket(socketName(profile, key));
  await unlink(location(profile).marker);
}

export async function listen(
  profile: string,
  dispatch: (owner: string, action: Action) => Promise<Response>,
) {
  const key = randomBytes(32).toString("hex");
  const { marker } = location(profile);
  const path = socketName(profile, key);
  await clearSocket(path);
  const server = createServer((socket) => {
    socket.setTimeout(6000, () => socket.destroy());
    async function handle() {
      const packet = requestSchema.parse(await read(socket, maxRequest));
      if (packet.key !== key) return socket.destroy();
      const reply = await dispatch(packet.owner, packet.action);
      socket.end(JSON.stringify(responseSchema.parse(reply)) + "\n");
    }
    void handle().catch(() => socket.destroy());
  });
  server.maxConnections = 32;
  const temp = marker + "." + key.slice(0, 16);
  try {
    server.listen(path);
    await once(server, "listening");
    if (process.platform !== "win32") await chmod(path, 0o600);
    await writeFile(temp, key, { flag: "wx", mode: 0o600 });
    await rename(temp, marker);
  } catch (error) {
    server.close();
    await unlink(temp).catch(() => {});
    throw error;
  }
  return async function close(clean: boolean) {
    // Remove the marker before acknowledging a stop. The current request still
    // needs its socket, so drain connections after closing the listener.
    try {
      if (clean) unlinkSync(marker);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  };
}

async function exchange(profile: string, key: string, request: { owner: string; action: Action }) {
  const socket = createConnection(socketName(profile, key));
  const timer = setTimeout(() => socket.destroy(), 6000);
  try {
    // Only a failed connection can trigger startup. Never retransmit an
    // acknowledged or possibly delivered operation after a transport failure.
    try {
      await Promise.race([
        once(socket, "connect"),
        once(socket, "close").then(() => {
          throw new Error("Disconnected");
        }),
      ]);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ECONNREFUSED" || code === "ENOENT") return;
      throw error;
    }
    const body = requestSchema.parse({ version: 1, key, ...request });
    socket.write(JSON.stringify(body) + "\n");
    return responseSchema.parse(await read(socket, maxResponse));
  } finally {
    clearTimeout(timer);
    socket.destroy();
  }
}

export async function localRequest(
  profile: string,
  request: { owner: string; action: Action },
  launch: () => void,
): Promise<Response> {
  const key = await readKey(profile);
  if (key) {
    const result = await exchange(profile, key, request);
    if (result) return result;
  }
  const action = request.action.type;
  if (action === "stop" && !key) return { type: "ok" };
  if (action !== "start" && action !== "submit" && (action !== "sync" || !key))
    return { type: "offline" };
  const deadline = Date.now() + startupMs;
  let release: Awaited<ReturnType<typeof reserveLaunch>>;
  try {
    while (Date.now() < deadline) {
      const ready = await readKey(profile);
      if (!ready && action === "sync") return { type: "offline" };
      if (ready && ready !== key) {
        const result = await exchange(profile, ready, request);
        if (result) return result;
      }
      if (!release) {
        release = await reserveLaunch(profile);
        // A peer may have published the endpoint while we acquired the reservation.
        if (release && (await readKey(profile)) === key) launch();
      }
      await delay(75);
    }
    return { type: "error", reason: "unavailable" };
  } finally {
    await release?.();
  }
}
