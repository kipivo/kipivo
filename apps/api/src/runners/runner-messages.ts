import {
  isTerminal,
  maxArtifactBytes,
  type RunnerMessage,
  type ServerMessage,
} from "@kipivo/protocol";
import { and, eq, isNull, sql } from "drizzle-orm";
import { assignedRun } from "../access";
import type { AssessApproval } from "../bots/auto-approver";
import { openMergeApproval, recordApprovalRequest } from "../bots/bot-approvals";
import { addBotMessage } from "../bots/bots";
import { queueChannelReply } from "../channels/outbox";
import type { Db, Tx } from "@kipivo/db/factory";
import {
  artifacts,
  events,
  files,
  runners,
  runnerTokens,
  runs,
  runInputs,
} from "@kipivo/db/schema";
import type { Realtime } from "../realtime";
import type { NotifyRun } from "../push";
import {
  isAlongsideRoutineRun,
  routineReportNotice,
  type NotifyRoutineReport,
} from "../routines/routine-report";
import { runTransaction, transitionRun } from "../runs";
import { finishCheckpointRestore } from "./checkpoint-restores";

import { validVisualPreview } from "../storage/visual-preview";

type RunMessage = Exclude<RunnerMessage, { type: "hello" | "ping" | "pong" }>;
type StateMessage = Exclude<
  RunMessage,
  {
    type:
      | "events"
      | "run.approval_request"
      | "run.input_received"
      | "checkpoint.restored"
      | "checkpoint.failed";
  }
>;
type Run = typeof runs.$inferSelect;

export async function lockRunner(tx: Tx, runnerId: string) {
  const [runner] = await tx.select().from(runners).where(eq(runners.id, runnerId)).for("update");
  return runner;
}

export async function tokenActive(tx: Tx, runnerId: string) {
  const [token] = await tx
    .select({ id: runnerTokens.id })
    .from(runnerTokens)
    .where(and(eq(runnerTokens.runnerId, runnerId), isNull(runnerTokens.revokedAt)));
  return !!token;
}

async function persistEvents(
  tx: Tx,
  run: Run,
  batch: Extract<RunMessage, { type: "events" }>["events"],
) {
  const inserted = await tx
    .insert(events)
    .values(
      batch.map((event) => ({
        ...event,
        runId: run.id,
        // Let PostgreSQL parse the JSON text once instead of asking Bun SQL to encode it as a JSON string.
        payload: sql`${JSON.stringify(event.payload)}::text::jsonb`,
      })),
    )
    .onConflictDoNothing({ target: [events.runId, events.seq] })
    .returning({ seq: events.seq });
  // The first gap ends the ack range, even when later events have already arrived.
  const [cursor] = await tx.execute<{ seq: number }>(sql`
    select coalesce(min(expected) filter (where seq <> expected), max(seq) + 1::bigint, ${run.ackedSeq}::bigint + 1)::bigint - 1 as seq
    from (select seq, ${run.ackedSeq}::bigint + row_number() over (order by seq) as expected
          from ${events} where ${events.runId} = ${run.id} and seq > ${run.ackedSeq}) ordered
  `);
  const seq = Number(cursor?.seq ?? run.ackedSeq);
  if (seq !== run.ackedSeq) await tx.update(runs).set({ ackedSeq: seq }).where(eq(runs.id, run.id));
  return { seq, inserted: inserted.length > 0 };
}

export function truncateArtifact(content: string) {
  const utf8 = Buffer.from(content);
  if (utf8.length <= maxArtifactBytes) return { content, truncated: false };
  let end = maxArtifactBytes;
  while ((utf8[end]! & 0xc0) === 0x80) end--;
  return { content: utf8.subarray(0, end).toString("utf8"), truncated: true };
}

async function applyRunMessage(
  tx: Tx,
  run: Run,
  projectKind: "git" | "directory",
  message: StateMessage,
  collect: NotifyRun,
): Promise<Run | boolean | undefined> {
  switch (message.type) {
    case "run.accepted": {
      if (run.status !== "dispatching") return false;
      if (projectKind === "git" && (!message.branch || !message.base_sha)) return false;
      if (projectKind === "directory" && (message.branch !== null || message.base_sha !== null))
        return false;
      const startedAt = new Date();
      return transitionRun(tx, run.id, "dispatching", "running", {
        branch: message.branch,
        baseSha: message.base_sha,
        startedAt,
        dispatchDeadline: null,
        timings: { queuedMs: Math.min(2_147_483_647, Math.max(0, +startedAt - +run.createdAt)) },
      });
    }
    case "artifact": {
      if (run.status !== "running") return false;
      if (
        message.kind === "visual_preview" &&
        (message.file_id ||
          message.truncated ||
          !(await validVisualPreview(tx, run.id, message.content)))
      )
        return false;
      if (message.file_id) {
        const [uploaded] = await tx
          .select({ id: files.id })
          .from(files)
          .where(
            and(
              eq(files.id, message.file_id),
              eq(files.runId, run.id),
              eq(files.artifactKind, message.kind),
              eq(files.kind, "artifact_blob"),
            ),
          );
        if (!uploaded) return false;
      }
      const limited = truncateArtifact(message.content);
      const fields = {
        content: limited.content,
        fileId: message.file_id ?? null,
        truncated: message.truncated || limited.truncated,
      };
      await tx
        .insert(artifacts)
        .values({ runId: run.id, kind: message.kind, ...fields })
        .onConflictDoUpdate({ target: [artifacts.runId, artifacts.kind], set: fields });
      return true;
    }
    case "run.finished": {
      if (run.status !== "running") return false;
      const patch = {
        headSha: message.head_sha,
        summary: message.summary.replaceAll("\0", ""),
        ...(message.timings && { timings: { ...run.timings, ...message.timings } }),
      };
      if (message.outcome === "error")
        return transitionRun(
          tx,
          run.id,
          "running",
          "failed",
          {
            ...patch,
            errorCode: message.error_code,
          },
          collect,
        );
      const stored = await tx
        .select({
          kind: artifacts.kind,
          content: artifacts.content,
          truncated: artifacts.truncated,
        })
        .from(artifacts)
        .where(eq(artifacts.runId, run.id));
      const diff = stored.find(({ kind }) => kind === "diff");
      if (!diff || !stored.some(({ kind }) => kind === "checks")) return false;
      if (projectKind === "git" && !message.head_sha) return false;
      if (projectKind === "directory" && (message.head_sha !== null || message.checkpoint_sha))
        return false;
      if (message.checkpoint_sha && message.checkpoint_sha !== message.head_sha) return false;
      const status =
        projectKind === "directory" ||
        (!run.conflictResolution && !diff.truncated && diff.content.trim() === "")
          ? "completed"
          : "awaiting_review";
      return transitionRun(
        tx,
        run.id,
        "running",
        status,
        {
          ...patch,
          checkpointSha: message.checkpoint_sha ?? null,
          changedFiles: message.changed_files ?? null,
        },
        collect,
      );
    }
    case "run.cancelled":
      if (run.status !== "cancelling") return false;
      return transitionRun(tx, run.id, "cancelling", "cancelled");
    case "merge.succeeded":
      if (run.status !== "merging") return false;
      return transitionRun(tx, run.id, "merging", "merged", {
        mergedSha: message.merged_sha,
        ...(message.timings && { timings: { ...run.timings, ...message.timings } }),
      });
    case "merge.conflict":
      if (run.status !== "merging") return false;
      return transitionRun(
        tx,
        run.id,
        "merging",
        "awaiting_review",
        { errorCode: message.error_code },
        collect,
      );
  }
}

export async function recordRunnerMessage(
  db: Db,
  realtime: Realtime,
  connection: { runnerId: string; id: string; approvalRequests: boolean },
  message: RunMessage,
  notify: NotifyRun,
  notifyRoutineReport?: NotifyRoutineReport,
  reviewRun?: (runId: string) => void,
  assessApproval?: AssessApproval,
) {
  const result = await runTransaction(db, notify, async (tx, collect) => {
    const runner = await lockRunner(tx, connection.runnerId);
    if (runner?.connectionId !== connection.id || !(await tokenActive(tx, connection.runnerId)))
      return { active: false } as const;
    const row = await assignedRun(tx, runner.id, message.run_id);
    if (message.type === "run.approval_request") {
      const interactive = runner.capabilities?.interactive_prompts;
      const reply = (
        decision: "approve" | "reject",
        detail?: {
          note?: string;
          answers?: Extract<ServerMessage, { type: "run.approval_decision" }>["answers"];
        },
      ): ServerMessage => ({
        type: "run.approval_decision",
        run_id: message.run_id,
        request_id: message.request_id,
        decision,
        ...(interactive && detail?.note ? { note: detail.note } : {}),
        ...(interactive && decision === "approve" && detail?.answers
          ? { answers: detail.answers }
          : {}),
      });
      if (
        !connection.approvalRequests ||
        !row ||
        row.run.status !== "running" ||
        (!interactive &&
          (!row.run.botId ||
            message.context ||
            message.patch_preview !== undefined ||
            message.patch_truncated !== undefined ||
            message.questions ||
            message.plan_markdown)) ||
        (message.kind === "agent_question" &&
          !runner.capabilities?.executor_features?.[row.run.executor]?.questions) ||
        (message.kind === "plan_review" && row.run.flowMode !== "wait_for_go")
      ) {
        return { active: true, reply: reply("reject") } as const;
      }
      const { decision, changed, created, note, answers } = await recordApprovalRequest(
        tx,
        {
          run: row.run,
          projectId: row.project.id,
          workspaceId: row.project.workspaceId,
        },
        message,
        interactive,
        assessApproval &&
          (() =>
            assessApproval({
              workspaceId: row.project.workspaceId,
              botId: row.run.botId ?? undefined,
              intent: row.task.prompt,
              target: message.target,
              description: message.description,
            })),
      );
      return {
        active: true,
        reply: decision ? reply(decision, { note, answers }) : undefined,
        changed: !!changed,
        workspaceId: row.project.workspaceId,
        approval: created,
      } as const;
    }
    if (!row) return { active: true } as const;
    if (message.type === "run.input_received") {
      if (runner.capabilities?.run_steer)
        await tx
          .update(runInputs)
          .set({ receivedAt: new Date() })
          .where(
            and(
              eq(runInputs.runId, row.run.id),
              eq(runInputs.id, message.input_id),
              isNull(runInputs.receivedAt),
            ),
          );
      return { active: true } as const;
    }
    if (message.type === "events") {
      const persisted = await persistEvents(tx, row.run, message.events);
      const reply: ServerMessage = { type: "ack", run_id: row.run.id, seq: persisted.seq };
      return { active: true, reply, inserted: persisted.inserted } as const;
    }
    const workspaceId = row.project.workspaceId;
    const projectId = row.project.id;
    if (message.type === "checkpoint.restored" || message.type === "checkpoint.failed") {
      const changed =
        !!runner.capabilities?.checkpoints &&
        (await finishCheckpointRestore(tx, row.run, projectId, message));
      return { active: true, changed, workspaceId } as const;
    }
    if (
      message.type === "run.finished" &&
      message.outcome === "ok" &&
      ((message.checkpoint_sha && !runner.capabilities?.checkpoints) ||
        (message.changed_files !== undefined && !runner.capabilities?.changed_files))
    )
      return { active: true } as const;
    if (
      !runner.capabilities?.run_evidence &&
      ((message.type === "artifact" &&
        (message.kind === "raw_log" || message.kind === "visual_preview")) ||
        ((message.type === "run.finished" || message.type === "merge.succeeded") &&
          message.timings))
    )
      return { active: true } as const;
    const applied = await applyRunMessage(tx, row.run, row.project.kind, message, collect);
    const changed = !!applied;
    const updated = typeof applied === "object" ? applied : undefined;
    let terminal = !!updated && isTerminal(updated.status);
    let approval: Awaited<ReturnType<typeof openMergeApproval>>;
    if (changed && row.run.botId) {
      if (
        message.type === "run.finished" &&
        !row.run.parentMessageId &&
        !(await isAlongsideRoutineRun(tx, row.run))
      ) {
        const content = message.summary.replaceAll("\0", "").trim();
        if (content) {
          const reply = await addBotMessage(tx, {
            botId: row.run.botId,
            runId: row.run.id,
            projectId,
            role: "assistant",
            kind: "text",
            content,
          });
          await queueChannelReply(tx, { botId: row.run.botId, messageId: reply.id, text: content });
        }
      }
      if (updated?.status === "awaiting_review") {
        approval = await openMergeApproval(
          tx,
          { run: updated, projectId, workspaceId },
          message.type === "merge.conflict",
        );
        terminal = approval?.status === "rejected";
      }
    }
    const routineReport = terminal
      ? await routineReportNotice(tx, updated ?? row.run, workspaceId)
      : undefined;
    const shouldReview =
      !!row.project.reviewerBotId &&
      message.type === "run.finished" &&
      updated?.status === "awaiting_review" &&
      (!updated.botId || approval?.status === "pending");
    return {
      active: true,
      changed,
      terminal,
      workspaceId,
      approval,
      routineReport,
      shouldReview,
    } as const;
  });
  if (result.routineReport) notifyRoutineReport?.(result.routineReport);
  if (result.shouldReview) reviewRun?.(message.run_id);
  if (result.changed) {
    if (message.type === "artifact") realtime.event(message.run_id);
    else await realtime.changed(result.workspaceId, message.run_id);
  }
  if (result.inserted) realtime.event(message.run_id);
  return result;
}
