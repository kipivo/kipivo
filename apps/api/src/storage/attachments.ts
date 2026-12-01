import { maxRunAttachmentBytes } from "@kipivo/protocol";
import { ORPCError } from "@orpc/server";
import { and, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import type { Db, Tx } from "@kipivo/db/factory";
import { files, projects, runnerTokens, runs, tasks } from "@kipivo/db/schema";
import { authenticateRunner } from "../runners/runner-tokens";

const validUntil = () => or(isNull(files.expiresAt), gt(files.expiresAt, new Date()));

export async function validateAttachments(tx: Tx, workspaceId: string, fileIds?: string[]) {
  if (!fileIds?.length) return;
  const rows = await tx
    .select({ size: files.sizeBytes })
    .from(files)
    .where(
      and(
        eq(files.workspaceId, workspaceId),
        eq(files.kind, "attachment"),
        inArray(files.id, fileIds),
        validUntil(),
      ),
    )
    .for("key share");
  if (rows.length !== fileIds.length) throw new ORPCError("NOT_FOUND");
  if (rows.reduce((total, row) => total + row.size, 0) > maxRunAttachmentBytes)
    throw new ORPCError("PAYLOAD_TOO_LARGE");
}

export async function assignedAttachment(db: Db, headers: Headers, runId: string, fileId: string) {
  const runner = await authenticateRunner(db, headers);
  const [row] = await db
    .select({ file: files })
    .from(runs)
    .innerJoin(tasks, eq(tasks.id, runs.taskId))
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .innerJoin(runnerTokens, eq(runnerTokens.runnerId, runs.runnerId))
    .innerJoin(
      files,
      and(eq(files.workspaceId, projects.workspaceId), sql`${files.id} = any(${tasks.fileIds})`),
    )
    .where(
      and(
        eq(runs.id, runId),
        eq(runs.runnerId, runner.id),
        eq(projects.workspaceId, runner.workspaceId),
        inArray(runs.status, ["dispatching", "running"]),
        isNull(runnerTokens.revokedAt),
        eq(files.id, fileId),
        eq(files.kind, "attachment"),
        validUntil(),
      ),
    );
  if (!row) throw new ORPCError("NOT_FOUND");
  return row.file;
}
