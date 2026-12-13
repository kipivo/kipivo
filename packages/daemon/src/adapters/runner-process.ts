import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import readline from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import type { RunnerPort } from "@kipivo/core";
import {
  RunnerFrameSchema,
  type RunnerRequest,
  type CoreToRunnerMessage,
  type RunnerToCoreMessage,
} from "@kipivo/protocol/runner";

export interface LocalRunnerOptions {
  binaryPath: string;
  stateDir: string;
  maxConcurrency?: number;
}
interface Endpoint {
  socket: string;
  secret: string;
  id: string;
  pid: number;
}
type EventFrame = { seq: number; message: RunnerToCoreMessage };
function clearEndpoint(file: string, ep: Endpoint) {
  fs.rmSync(file, { force: true });
  if (
    process.platform !== "win32" &&
    /^\/tmp\/kipivo-runner-[a-zA-Z0-9]{6}\/ipc$/.test(ep.socket)
  ) {
    try {
      fs.unlinkSync(ep.socket);
    } catch {
      /* listener already removed */
    }
    try {
      fs.rmdirSync(path.dirname(ep.socket));
    } catch {
      /* never recursively remove */
    }
  }
}
function alive(pid: number) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
async function connect(socketPath: string) {
  const socket = net.createConnection(socketPath);
  try {
    await once(socket, "connect", { signal: AbortSignal.timeout(1500) });
    return socket;
  } catch (error) {
    socket.destroy();
    throw error;
  }
}

export class LocalRunnerClient implements RunnerPort {
  readonly #options: LocalRunnerOptions;
  readonly #file: string;
  readonly #handlers = new Set<(msg: RunnerToCoreMessage) => void>();
  readonly #disconnectHandlers = new Set<(reason: string) => void>();
  readonly #waiters = new Map<string, { ok: () => void; fail: (e: Error) => void }>();
  #initial: EventFrame[] | null = [];
  #endpoint?: Endpoint;
  #socket?: net.Socket;
  #ready = false;
  #closing = false;
  #restoring?: Promise<void>;
  #resync?: () => Promise<void>;
  readonly #recovered = new Set<string>();
  watch(resync: () => Promise<void>) {
    this.#resync = resync;
  }
  takeReceipts() {
    const ids = Array.from(this.#recovered);
    this.#recovered.clear();
    return ids;
  }
  async #restore() {
    for (const pause of [100, 250, 500, 1000, 2000]) {
      await delay(pause);
      if (this.#closing) return;
      try {
        this.#initial = [];
        await this.start();
        if (this.#closing) return;
        await this.#resync?.();
        return;
      } catch {
        this.#socket?.destroy();
      }
    }
  }
  maxConcurrency = 1;
  constructor(options: LocalRunnerOptions) {
    this.#options = options;
    this.#file = path.join(options.stateDir, "run", "runner.json");
    fs.mkdirSync(path.dirname(this.#file), { recursive: true, mode: 0o700 });
  }
  get connected() {
    return this.#ready && !this.#restoring && !this.#closing;
  }
  #spawn(): Endpoint {
    const { stateDir, binaryPath, maxConcurrency } = this.#options;
    const id = randomUUID();
    const socket =
      process.platform === "win32"
        ? `\\\\.\\pipe\\kipivo-runner-${id}`
        : path.join(fs.mkdtempSync("/tmp/kipivo-runner-"), "ipc");
    const secret = randomBytes(32).toString("hex");
    const child = spawn(
      binaryPath,
      [
        "--listen",
        socket,
        "--state-dir",
        stateDir,
        "--runner-id",
        id,
        "--max-concurrency",
        String(maxConcurrency ?? 4),
      ],
      { detached: true, stdio: ["pipe", "ignore", "ignore"], windowsHide: true },
    );
    child.on("error", () => {});
    child.stdin.on("error", () => {});
    if (!child.pid) {
      clearEndpoint(this.#file, { socket, secret, id, pid: 0 });
      throw new Error("Cannot launch Runner");
    }
    const ep = { socket, secret, id, pid: child.pid };
    const stage = this.#file + "." + id;
    fs.writeFileSync(stage, JSON.stringify(ep), { mode: 0o600, flag: "wx" });
    fs.renameSync(stage, this.#file);
    child.stdin.end(secret + "\n");
    child.unref();
    return ep;
  }
  async start() {
    let ep: Endpoint | undefined;
    if (fs.existsSync(this.#file)) {
      const prev = JSON.parse(fs.readFileSync(this.#file, "utf8")) as Endpoint;
      if (alive(prev.pid)) ep = prev;
      else clearEndpoint(this.#file, prev);
    }
    ep ??= this.#spawn();
    this.#endpoint = ep;
    const deadline = Date.now() + 5000;
    let socket: net.Socket;
    for (;;) {
      try {
        socket = await connect(ep.socket);
        break;
      } catch (error) {
        if (!alive(ep.pid)) {
          clearEndpoint(this.#file, ep);
          throw new Error("Runner stopped during startup", { cause: error });
        }
        if (Date.now() >= deadline) throw new Error("Runner unavailable", { cause: error });
        await delay(25);
      }
    }
    this.#socket = socket;
    const handshake = Promise.withResolvers<void>();
    const lines = readline.createInterface({ input: socket });
    lines.on("error", () => socket.destroy());
    const timeout = setTimeout(() => socket.destroy(new Error("Runner handshake timeout")), 5000);
    socket.on("error", () => {
      /* close handles all pending requests */
    });
    socket.once("close", () => {
      lines.close();
      if (this.#socket !== socket) return;
      const wasReady = this.#ready;
      this.#ready = false;
      const err = new Error("Runner connection closed");
      handshake.reject(err);
      for (const waiter of this.#waiters.values()) waiter.fail(err);
      this.#waiters.clear();
      if (!this.#closing && wasReady) {
        for (const handler of this.#disconnectHandlers) handler(err.message);
        if (this.#resync && !this.#restoring) {
          this.#restoring = this.#restore().finally(() => {
            this.#restoring = undefined;
          });
        }
      }
    });
    lines.on("line", (line) => {
      let frame;
      try {
        frame = RunnerFrameSchema.parse(JSON.parse(line));
      } catch {
        socket.destroy(new Error("Invalid Runner frame"));
        return;
      }
      if (frame.frame === "received") {
        const waiter = this.#waiters.get(frame.requestId);
        if (waiter) waiter.ok();
        else if (frame.requestId.startsWith("outbox:"))
          this.#recovered.add(frame.requestId.slice(7));
        return;
      }
      const msg = frame.message;
      if (msg.type === "runner.hello") {
        if (
          this.#ready ||
          msg.runnerId !== ep.id ||
          msg.minSupportedVersion > msg.protocolVersion ||
          !msg.capabilities.includes("bot_sandbox")
        ) {
          socket.destroy(new Error("Runner identity or capabilities mismatch"));
          return;
        }
        this.maxConcurrency = msg.maxConcurrency;
        this.#ready = true;
        handshake.resolve();
        return;
      }
      if (!this.#ready) {
        socket.destroy();
        return;
      }
      if (this.#initial) this.#initial.push(frame);
      else {
        try {
          this.#deliver(frame);
        } catch {
          socket.destroy(new Error("Core failed to apply Runner event"));
        }
      }
    });
    socket.write(ep.secret + "\n");
    try {
      await handshake.promise;
    } finally {
      clearTimeout(timeout);
    }
  }
  #deliver({ message, seq }: EventFrame) {
    for (const handler of this.#handlers) handler(message);
    if (seq > 0 && !this.#closing) this.#write({ frame: "confirm", seq });
  }
  async resume() {
    const queued = this.#initial ?? [];
    this.#initial = null;
    for (const frame of queued) this.#deliver(frame);
    // Barrier: the Runner sends its unconfirmed events before acknowledging this request.
    await this.send({ type: "execution.reconcile", executionIds: [] });
  }
  #write(frame: RunnerRequest) {
    if (!this.#socket?.writable || !this.#ready) throw new Error("Runner disconnected");
    this.#socket.write(JSON.stringify(frame) + "\n");
  }
  async send(message: CoreToRunnerMessage, operationId?: string) {
    const requestId = operationId ? "outbox:" + operationId : randomUUID();
    if (this.#waiters.has(requestId)) throw new Error("Duplicate Runner request");
    const ack = Promise.withResolvers<void>();
    this.#waiters.set(requestId, { ok: ack.resolve, fail: ack.reject });
    const timeout = setTimeout(() => {
      ack.reject(new Error("Runner acknowledgement timeout"));
      this.#socket?.destroy();
    }, 10000);
    try {
      this.#write({ frame: "request", requestId, message });
      await ack.promise;
    } finally {
      clearTimeout(timeout);
      this.#waiters.delete(requestId);
    }
  }
  onMessage(handler: (msg: RunnerToCoreMessage) => void) {
    this.#handlers.add(handler);
    return () => {
      this.#handlers.delete(handler);
    };
  }
  onDisconnect(handler: (reason: string) => void) {
    this.#disconnectHandlers.add(handler);
    return () => {
      this.#disconnectHandlers.delete(handler);
    };
  }
  async shutdown(reason = "explicit shutdown") {
    this.#closing = true;
    await this.#restoring;
    const ep = this.#endpoint;
    if (!ep) return;
    if (this.#ready) {
      try {
        await this.send({ type: "runner.shutdown", reason, gracePeriodMs: 5000 });
      } catch {
        /* The peer may close immediately after accepting shutdown. */
      }
    }
    this.#socket?.destroy();
    const deadline = Date.now() + 5000;
    while (alive(ep.pid) && Date.now() < deadline) await delay(20);
    if (!alive(ep.pid)) clearEndpoint(this.#file, ep);
    else throw new Error("Runner shutdown unconfirmed");
  }
}
