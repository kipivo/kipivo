import { type z } from "zod";
import { artifactKind } from "@kipivo/protocol";
import { ORPCError } from "@orpc/server";
import { file } from "bun";
import { and, eq, isNull } from "drizzle-orm";
import type { Db, Tx } from "../db";
import { files, projects, runnerTokens, runs, tasks, workspaces } from "../db/schema";
import { authenticateRunner } from "../runners/runner-tokens";
import type { StorageAdapter } from "./adapter";
import { uploadFilename, withUpload } from "./upload";

type Kind = z.infer<typeof artifactKind>;

async function artifactScope(db: Db | Tx, headers: Headers, runId: string, lock: boolean) {
  const runner = await authenticateRunner(db, headers);
  const query = db
    .select({ workspaceId: workspaces.id, uploaderId: workspaces.ownerId })
    .from(runs)
    .innerJoin(tasks, eq(tasks.id, runs.taskId))
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .innerJoin(workspaces, eq(workspaces.id, projects.workspaceId))
    .innerJoin(runnerTokens, eq(runnerTokens.runnerId, runs.runnerId))
    .where(
      and(
        eq(runs.id, runId),
        eq(runs.runnerId, runner.id),
        eq(runs.status, "running"),
        eq(workspaces.id, runner.workspaceId),
        isNull(runnerTokens.revokedAt),
      ),
    );
  const [scope] = await (lock ? query.for("update", { of: runs }) : query);
  if (!scope) throw new ORPCError("NOT_FOUND");
  return scope;
}

export async function uploadArtifact(
  db: Db,
  adapter: StorageAdapter,
  request: Request,
  runId: string,
  kind: Kind,
  limit: number,
) {
  await artifactScope(db, request.headers, runId, false);
  const filename = uploadFilename(
    request.headers.get("x-kipivo-filename") ?? (kind === "diff" ? "changes.diff" : kind),
  );
  return withUpload(request, limit, async ({ path, ...upload }) => {
    const id = Bun.randomUUIDv7();
    let stored = false;
    try {
      return await db.transaction(async (tx) => {
        const scope = await artifactScope(tx, request.headers, runId, true);
        const [existing] = await tx
          .select({ id: files.id, sha256: files.sha256 })
          .from(files)
          .where(and(eq(files.runId, runId), eq(files.artifactKind, kind)));
        if (existing) {
          if (existing.sha256 !== upload.sha256) throw new ORPCError("CONFLICT");
          return { id: existing.id };
        }
        stored = true;
        await adapter.put(id, file(path));
        await tx.insert(files).values({
          ...scope,
          ...upload,
          id,
          filename,
          storageKey: id,
          runId,
          artifactKind: kind,
          kind: "artifact_blob",
        });
        return { id };
      });
    } catch (error) {
      if (stored) await adapter.delete(id).catch(() => {});
      throw error;
    }
  });
}
