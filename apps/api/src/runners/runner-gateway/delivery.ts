import { and, eq, inArray, isNotNull, ne } from "drizzle-orm";
import { lockApprovalPolicy, matchApprovalRule } from "../../bots/approval-rules";
import type { Db, Tx } from "../../db";
import { approvals, runs } from "../../db/schema";
import { commandStillPending, nextCommands } from "../dispatch";
import type { Realtime } from "../../realtime";
import type { RunnerLeases } from "../runner-leases";
import { lockRunner, tokenActive } from "../runner-messages";
import { send, type Socket } from "./session";

export class RunnerDelivery {
  constructor(
    private readonly db: Db,
    private readonly realtime: Realtime,
    private readonly leases: RunnerLeases,
    private readonly dispatchTimeoutMs: number,
  ) {}

  private async withOwner(socket: Socket, deliver: (tx: Tx) => void | Promise<void>) {
    const { runnerId, id } = socket.data;
    const delivered = await this.db.transaction(async (tx) => {
      const runner = await lockRunner(tx, runnerId);
      if (
        runner?.connectionId !== id ||
        !(await tokenActive(tx, runnerId)) ||
        (await this.leases.owner(runnerId)) !== id ||
        socket.data.closed
      )
        return false;
      await deliver(tx);
      return true;
    });
    if (!delivered && !socket.data.closed) socket.close(1008, "no active runner connection");
  }

  async sendCleanup(socket: Socket, runId: string) {
    if (!socket.data.cleanupPush) return;
    await this.withOwner(socket, () => {
      if (send(socket, { type: "run.cleanup", run_id: runId }) === 0)
        socket.close(1011, "cleanup delivery failed");
    });
  }

  async sendApprovalDecision(socket: Socket, approvalId: string) {
    if (!socket.data.approvalRequests) return;
    await this.withOwner(socket, async (tx) => {
      const [row] = await tx
        .select({ approval: approvals, runStatus: runs.status })
        .from(approvals)
        .innerJoin(runs, eq(runs.id, approvals.runId))
        .where(
          and(
            eq(approvals.id, approvalId),
            eq(runs.runnerId, socket.data.runnerId),
            isNotNull(approvals.requestId),
            ne(approvals.status, "pending"),
          ),
        )
        .for("update", { of: runs });
      if (!row?.approval.runId || !row.approval.requestId) return;
      const { approval } = row;
      await lockApprovalPolicy(tx, approval.workspaceId);
      const blocked =
        (await matchApprovalRule(tx, approval.workspaceId, approval.payload.target)) === "block";
      if (
        send(socket, {
          type: "run.approval_decision",
          run_id: row.approval.runId,
          request_id: row.approval.requestId,
          decision:
            row.runStatus === "running" && approval.status === "approved" && !blocked
              ? "approve"
              : "reject",
        }) === 0
      )
        socket.close(1011, "approval decision delivery failed");
    });
  }

  async dispatch(socket: Socket) {
    const { runnerId, id, sent } = socket.data;
    if ((await this.leases.owner(runnerId)) !== id) {
      socket.close(1008, "connection expired");
      return;
    }
    const next = await nextCommands(this.db, runnerId, id, new Date(), this.dispatchTimeoutMs);
    if (!next) {
      socket.close(1008, "no active runner connection");
      return;
    }
    const commandIds = new Set(next.commands.map((message) => message.run_id));
    for (const runId of sent.keys()) if (!commandIds.has(runId)) sent.delete(runId);
    const pending = next.commands.flatMap((message) => {
      const command = JSON.stringify(message);
      const restoreDeadline = next.restoreDeadlines.get(message.run_id);
      const key = restoreDeadline ? `${command}:${restoreDeadline}` : command;
      return !next.changed.has(message.run_id) && sent.get(message.run_id) === key
        ? []
        : [{ message, command, key, restoreDeadline }];
    });
    if (pending.length) {
      await this.withOwner(socket, async (tx) => {
        const ids = pending.map(({ message }) => message.run_id);
        const current = await tx
          .select({
            id: runs.id,
            status: runs.status,
            headSha: runs.headSha,
            mergeStrategy: runs.mergeStrategy,
            deadline: runs.dispatchDeadline,
            checkpointSha: runs.checkpointSha,
            checkpointRestoreStatus: runs.checkpointRestoreStatus,
          })
          .from(runs)
          .where(and(eq(runs.runnerId, runnerId), inArray(runs.id, ids)))
          .orderBy(runs.id)
          .for("update");
        const byId = new Map(current.map((run) => [run.id, run]));
        for (const { message, command, key, restoreDeadline } of pending) {
          const run = byId.get(message.run_id);
          if (!commandStillPending(message, run)) continue;
          if (restoreDeadline && run?.deadline?.getTime() !== restoreDeadline) continue;
          if (socket.sendText(command) === 0) {
            socket.close(1011, "command delivery failed");
            return;
          }
          sent.set(message.run_id, key);
        }
      });
    }
    await Promise.all(
      [...next.changed].map((runId) => this.realtime.changed(next.workspaceId, runId)),
    );
  }
}
