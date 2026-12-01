import {
  isTerminal,
  runnerMessage,
  runnerProtocolVersion,
  type ServerMessage,
} from "@kipivo/protocol";
import type { ServerWebSocket } from "bun";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { AssessApproval } from "../../bots/auto-approver";
import type { Db } from "@kipivo/db/factory";
import { runners, runs } from "@kipivo/db/schema";
import type { NotifyApproval, NotifyRun } from "../../push";
import type { Realtime, RunnerSignal } from "../../realtime";
import type { NotifyRoutineReport } from "../../routines/routine-report";
import type { RunnerLeases } from "../runner-leases";
import { lockRunner, recordRunnerMessage, tokenActive } from "../runner-messages";

export interface Connection {
  id: string;
  runnerId: string;
  queue: Promise<void>;
  helloTimer?: ReturnType<typeof setTimeout>;
  ready: boolean;
  closed: boolean;
  cleanupPush: boolean;
  approvalRequests: boolean;
  runInput?: boolean;
  wakePending: boolean;
  sent: Map<string, string>;
}
export type Socket = ServerWebSocket<Connection>;
export const send = (socket: Socket, message: ServerMessage) =>
  socket.sendText(JSON.stringify(message));

export interface SessionServices {
  db: Db;
  realtime: Realtime;
  leases: RunnerLeases;
  sockets: Map<string, Socket>;
  notify: NotifyRun;
  notifyApproval: NotifyApproval;
  notifyRoutineReport?: NotifyRoutineReport;
  assessApproval?: AssessApproval;
  reviewRun?: (runId: string) => void;
  flushChannels: () => void;
  progress: (runId: string) => void;
  sendCleanup: (socket: Socket, runId: string) => Promise<void>;
  receiveSignal: (signal: RunnerSignal) => void;
}

export async function receiveRunnerMessage(
  socket: Socket,
  raw: string | Buffer,
  {
    db,
    realtime,
    leases,
    sockets,
    notify,
    notifyApproval,
    notifyRoutineReport,
    reviewRun,
    assessApproval,
    flushChannels,
    progress,
    sendCleanup,
    receiveSignal,
  }: SessionServices,
) {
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
    const connected = await db.transaction(async (tx) => {
      const runner = await lockRunner(tx, data.runnerId);
      if (
        !runner ||
        runner.kind !== (message.kind ?? "local") ||
        !(await tokenActive(tx, runner.id))
      )
        return;
      const reported = [...new Set(message.active_runs.map(({ run_id }) => run_id))];
      const knownRuns =
        reported.length > 0
          ? await tx
              .select({ id: runs.id, status: runs.status, seq: runs.ackedSeq })
              .from(runs)
              .where(and(eq(runs.runnerId, runner.id), inArray(runs.id, reported)))
          : [];
      await leases.change("connect", runner.id, data.id);
      await tx
        .update(runners)
        .set({
          connectionId: data.id,
          disconnectedAt: null,
          labels: message.capabilities.labels ?? [],
          capabilities: sql`${JSON.stringify(message.capabilities)}::text::jsonb`,
          lastSeenAt: new Date(),
        })
        .where(eq(runners.id, runner.id));
      return { workspaceId: runner.workspaceId, knownRuns };
    });
    if (!connected) return socket.close(1008, "runner is revoked");
    data.ready = true;
    data.cleanupPush = message.capabilities.cleanup_push === true;
    data.approvalRequests = message.capabilities.approval_requests === true;
    data.runInput = message.capabilities.run_steer === true;
    if (data.closed) return;
    const previous = sockets.get(data.runnerId);
    sockets.set(data.runnerId, socket);
    previous?.close(1008, "runner reconnected");
    send(socket, {
      type: "welcome",
      ok: true,
      protocol_version: runnerProtocolVersion,
      ...(data.approvalRequests && { approval_requests: true }),
      ...(message.capabilities.interactive_prompts && { interactive_prompts: true }),
      resume: connected.knownRuns
        .filter((run) => !isTerminal(run.status))
        .map((run) => ({ run_id: run.id, last_acked_seq: run.seq })),
      cleanup_run_ids: connected.knownRuns
        .filter((run) => isTerminal(run.status))
        .map((run) => run.id),
    });
    await realtime.changed(connected.workspaceId);
    receiveSignal({ type: "wake", runnerId: data.runnerId });
    return;
  }
  if (message.type === "hello") return socket.close(1008, "duplicate hello");
  if (message.type === "ping" || message.type === "pong") {
    if ((await leases.change("heartbeat", data.runnerId, data.id)) !== 1)
      return socket.close(1008, "connection expired");
    if (message.type === "ping") send(socket, { type: "pong" });
    return;
  }
  if ((await leases.owner(data.runnerId)) !== data.id)
    return socket.close(1008, "connection expired");
  const recorded = await recordRunnerMessage(
    db,
    realtime,
    data,
    message,
    notify,
    notifyRoutineReport,
    reviewRun,
    assessApproval,
  );
  if (!recorded.active) return socket.close(1008, "runner is revoked");
  if (recorded.reply) send(socket, recorded.reply);
  if (recorded.approval || (recorded.changed && message.type !== "artifact")) flushChannels();
  if (recorded.approval?.status === "pending") {
    const { id: approvalId, botId, workspaceId } = recorded.approval;
    notifyApproval({ approvalId, botId, workspaceId });
  }
  if (recorded.terminal) await sendCleanup(socket, message.run_id);
  if (recorded.changed && message.type !== "artifact" && message.type !== "run.approval_request") {
    progress(message.run_id);
    data.sent.delete(message.run_id);
    if (message.type !== "run.accepted") receiveSignal({ type: "wake", runnerId: data.runnerId });
  }
}
