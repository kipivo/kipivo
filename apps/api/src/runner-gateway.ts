import {
  isTerminal,
  runnerMessage,
  runnerProtocolVersion,
  type ServerMessage,
} from "@kipivo/protocol";
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import type { ServerWebSocket } from "bun";
import type { Db } from "./db";
import { runners, runs } from "./db/schema";
import { closeRunner, expireLostRuns, nextCommands } from "./dispatch";
import type { NotifyRun } from "./push";
import type { Realtime } from "./realtime";
import { lockRunner, recordRunnerMessage, tokenActive } from "./runner-messages";

const onlineKey = (runnerId: string) => `runner:online:${runnerId}`;
const leaseMs = 45_000;
const compareLease = `if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
if ARGV[2] == '0' then return redis.call('DEL', KEYS[1]) end
return redis.call('PEXPIRE', KEYS[1], ARGV[2])`;
export async function runnerIsOnline(realtime: Realtime, runnerId: string) {
  return (await realtime.redis.get(onlineKey(runnerId))) !== null;
}

interface Connection {
  id: string;
  runnerId: string;
  queue: Promise<void>;
  helloTimer?: ReturnType<typeof setTimeout>;
  ready: boolean;
  closed: boolean;
  sent: Map<string, { command: string; at: number }>;
}
type Socket = ServerWebSocket<Connection>;
const send = (socket: Socket, message: ServerMessage) => socket.sendText(JSON.stringify(message));

export class RunnerGateway {
  private readonly sockets = new Map<string, Socket>();
  private readonly timer: ReturnType<typeof setInterval>;
  private processing?: Promise<void>;
  private dirty = false;
  private stopped = false;

  constructor(
    private readonly db: Db,
    private readonly realtime: Realtime,
    private readonly notify: NotifyRun,
    private readonly options: {
      lostGraceMs: number;
      sweepMs: number;
      dispatchTimeoutMs: number;
    },
  ) {
    this.timer = setInterval(() => {
      void this.wake();
    }, options.sweepMs);
  }

  data(runnerId: string): Connection {
    return {
      id: Bun.randomUUIDv7(),
      runnerId,
      queue: Promise.resolve(),
      ready: false,
      closed: false,
      sent: new Map(),
    };
  }

  private async changeLease(
    connection: Pick<Connection, "runnerId" | "id">,
    milliseconds: number,
  ): Promise<boolean> {
    return (
      (await this.realtime.redis.send("EVAL", [
        compareLease,
        "1",
        onlineKey(connection.runnerId),
        connection.id,
        String(milliseconds),
      ])) === 1
    );
  }

  readonly websocket = {
    maxPayloadLength: 16 * 1024 * 1024,
    idleTimeout: 60,
    open: (socket: Socket) => {
      socket.data.helloTimer = setTimeout(() => socket.close(1008, "hello required"), 5_000);
    },
    message: (socket: Socket, raw: string | Buffer) => {
      const data = socket.data;
      data.queue = data.queue
        .then(() => this.receive(socket, raw))
        .catch((error) => {
          console.error("Runner message failed", error);
          socket.close(1011, "message could not be processed");
        });
    },
    close: (socket: Socket) => {
      const data = socket.data;
      data.closed = true;
      clearTimeout(data.helloTimer);
      if (this.sockets.get(data.runnerId) === socket) this.sockets.delete(data.runnerId);
      data.queue = data.queue
        .then(async () => {
          if (data.ready) await this.disconnected(data);
        })
        .catch((error) => console.error("Runner disconnect failed", error));
    },
  };

  private async receive(socket: Socket, raw: string | Buffer) {
    const data = socket.data;
    if (data.closed) return;
    let json: unknown;
    try {
      json = JSON.parse(typeof raw === "string" ? raw : raw.toString("utf8"));
    } catch {
      return socket.close(1007, "invalid JSON");
    }
    const parsed = runnerMessage.safeParse(json);
    if (!parsed.success) return socket.close(1007, "invalid runner message");
    const message = parsed.data;
    if (!data.ready) {
      if (message.type !== "hello") return socket.close(1008, "hello required");
      if (message.protocol_version !== runnerProtocolVersion) {
        send(socket, {
          type: "welcome",
          ok: false,
          protocol_version: runnerProtocolVersion,
          error_code: "protocol_incompatible",
        });
        return socket.close(1008, "protocol_incompatible");
      }
      clearTimeout(data.helloTimer);
      const connected = await this.db.transaction(async (tx) => {
        const runner = await lockRunner(tx, data.runnerId);
        if (!runner || !(await tokenActive(tx, runner.id))) return;
        const reported = [...new Set(message.active_runs.map(({ run_id }) => run_id))];
        const knownRuns =
          reported.length > 0
            ? await tx
                .select({ id: runs.id, status: runs.status, seq: runs.ackedSeq })
                .from(runs)
                .where(and(eq(runs.runnerId, runner.id), inArray(runs.id, reported)))
            : [];
        await this.realtime.redis.send("SET", [
          onlineKey(runner.id),
          data.id,
          "PX",
          String(leaseMs),
        ]);
        await tx
          .update(runners)
          .set({
            connectionId: data.id,
            disconnectedAt: null,
            capabilities: sql`${JSON.stringify(message.capabilities)}::text::jsonb`,
            lastSeenAt: new Date(),
          })
          .where(eq(runners.id, runner.id));
        return { workspaceId: runner.workspaceId, knownRuns };
      });
      if (!connected) return socket.close(1008, "runner is revoked");
      data.ready = true;
      if (data.closed) return;
      const previous = this.sockets.get(data.runnerId);
      this.sockets.set(data.runnerId, socket);
      previous?.close(1008, "runner reconnected");
      send(socket, {
        type: "welcome",
        ok: true,
        protocol_version: runnerProtocolVersion,
        resume: connected.knownRuns
          .filter((run) => !isTerminal(run.status))
          .map((run) => ({ run_id: run.id, last_acked_seq: run.seq })),
        cleanup_run_ids: connected.knownRuns
          .filter((run) => isTerminal(run.status))
          .map((run) => run.id),
      });
      await this.realtime.changed(connected.workspaceId);
      void this.wake();
      return;
    }
    if (message.type === "hello") return socket.close(1008, "duplicate hello");
    if (message.type === "ping" || message.type === "pong") {
      if (!(await this.changeLease(data, leaseMs))) return socket.close(1008, "connection expired");
      if (message.type === "ping") send(socket, { type: "pong" });
      return;
    }
    if ((await this.realtime.redis.get(onlineKey(data.runnerId))) !== data.id)
      return socket.close(1008, "connection expired");
    const recorded = await recordRunnerMessage(this.db, this.realtime, data, message, this.notify);
    if (!recorded.active) return socket.close(1008, "runner is revoked");
    if (recorded.reply) send(socket, recorded.reply);
    if (recorded.changed && message.type !== "artifact") void this.wake();
  }

  private async disconnected(connection: Pick<Connection, "runnerId" | "id">) {
    const result = await this.db.transaction(async (tx) => {
      const runner = await lockRunner(tx, connection.runnerId);
      if (!runner || runner.connectionId !== connection.id) return;
      await this.changeLease(connection, 0);
      return { workspaceId: runner.workspaceId, runs: await closeRunner(tx, runner, new Date()) };
    });
    if (result) {
      await this.realtime.changed(result.workspaceId);
      await Promise.all(result.runs.map((id) => this.realtime.changed(result.workspaceId, id)));
      void this.wake();
    }
  }

  revoke(runnerId: string) {
    this.sockets.get(runnerId)?.close(1008, "runner is revoked");
  }

  wake() {
    if (this.stopped) return;
    this.dirty = true;
    if (this.processing) return this.processing;
    this.processing = (async () => {
      while (this.dirty && !this.stopped) {
        this.dirty = false;
        await this.sweep();
      }
    })()
      .catch((error) => console.error("Runner sweep failed", error))
      .finally(() => {
        this.processing = undefined;
      });
    return this.processing;
  }

  private async sweep() {
    const online = await this.db
      .select({ runnerId: runners.id, id: runners.connectionId })
      .from(runners)
      .where(isNotNull(runners.connectionId));
    for (const { runnerId, id } of online) {
      if (id && (await this.realtime.redis.get(onlineKey(runnerId))) !== id)
        await this.disconnected({ runnerId, id });
    }
    const changes = await expireLostRuns(
      this.db,
      new Date(Date.now() - this.options.lostGraceMs),
      this.notify,
    );
    await Promise.all(
      changes.map(({ workspaceId, runId }) => this.realtime.changed(workspaceId, runId)),
    );
    for (const [runnerId, socket] of this.sockets) {
      if (socket.data.closed) continue;
      const now = new Date();
      const next = await nextCommands(
        this.db,
        runnerId,
        socket.data.id,
        now,
        this.options.dispatchTimeoutMs,
      );
      if (!next) {
        socket.close(1008, "no active runner connection");
        continue;
      }
      if ((await this.realtime.redis.get(onlineKey(runnerId))) !== socket.data.id) {
        socket.close(1008, "connection expired");
        continue;
      }
      const commandIds = new Set(next.commands.map((message) => message.run_id));
      for (const id of socket.data.sent.keys())
        if (!commandIds.has(id)) socket.data.sent.delete(id);
      for (const message of next.commands) {
        const command = JSON.stringify(message);
        const last = socket.data.sent.get(message.run_id);
        if (
          !next.changed.has(message.run_id) &&
          last?.command === command &&
          now.getTime() - last.at < 5_000
        )
          continue;
        if (socket.sendText(command) !== 0)
          socket.data.sent.set(message.run_id, { command, at: now.getTime() });
      }
      await Promise.all([...next.changed].map((id) => this.realtime.changed(next.workspaceId, id)));
    }
  }

  async stop() {
    this.stopped = true;
    clearInterval(this.timer);
    await this.processing;
    const sockets = [...this.sockets.values()];
    for (const socket of sockets) {
      socket.close(1001, "server closing");
      await socket.data.queue;
      await this.disconnected(socket.data);
    }
  }
}
