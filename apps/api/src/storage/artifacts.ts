import { recordUpload, uploadEntitlement } from "../billing/storage";
import {
  maxPreviewAssetBytes,
  maxPreviewAssets,
  previewAssetMime,
  type runnerArtifactKind,
} from "@kipivo/protocol";
import { ORPCError } from "@orpc/server";
import { file } from "bun";
import { and, count, eq, isNull } from "drizzle-orm";
import type { Db, Tx } from "@kipivo/db/factory";
import { files, projects, runnerTokens, runs, tasks, workspaces } from "@kipivo/db/schema";
import { authenticateRunner } from "../runners/runner-tokens";
import type { StorageAdapter } from "./adapter";
import { uploadFilename, withUpload } from "./upload";

type Kind = Exclude<typeof runnerArtifactKind._output, "visual_preview"> | "preview_asset";
const previewRetentionMs = 30 * 24 * 60 * 60 * 1_000;

async function verifyPreviewImage(path: string, mimeType: string) {
  const mime = previewAssetMime.safeParse(mimeType);
  if (!mime.success) throw new ORPCError("UNSUPPORTED_MEDIA_TYPE");
  const header = Buffer.from(await file(path).slice(0, 12).arrayBuffer());
  const valid = {
    "image/png": header.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
    "image/jpeg": header.subarray(0, 3).equals(Buffer.from([255, 216, 255])),
    "image/webp":
      header.subarray(0, 4).equals(Buffer.from("RIFF")) &&
      header.subarray(8, 12).equals(Buffer.from("WEBP")),
  };
  if (!valid[mime.data]) throw new ORPCError("UNSUPPORTED_MEDIA_TYPE");
}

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
  const initialScope = await artifactScope(db, request.headers, runId, false);
  const filename = uploadFilename(
    request.headers.get("x-kipivo-filename") ?? (kind === "diff" ? "changes.diff" : kind),
  );
  const preview = kind === "preview_asset";
  const entitlement = await uploadEntitlement(
    db,
    initialScope.workspaceId,
    preview ? Math.min(limit, maxPreviewAssetBytes) : limit,
    preview ? new Date(Date.now() + previewRetentionMs) : undefined,
  );
  return withUpload(request, entitlement.limit, async ({ path, ...upload }) => {
    if (preview) await verifyPreviewImage(path, upload.mimeType);
    if (kind === "raw_log" && upload.mimeType !== "text/plain")
      throw new ORPCError("UNSUPPORTED_MEDIA_TYPE");
    const id = Bun.randomUUIDv7();
    let stored = false;
    try {
      return await db.transaction(async (tx) => {
        const scope = await artifactScope(tx, request.headers, runId, true);
        if (preview) {
          const [used] = await tx
            .select({ count: count() })
            .from(files)
            .where(and(eq(files.runId, runId), eq(files.kind, "preview_asset")));
          if ((used?.count ?? 0) >= maxPreviewAssets) throw new ORPCError("CONFLICT");
        } else {
          const [existing] = await tx
            .select({ id: files.id, sha256: files.sha256 })
            .from(files)
            .where(and(eq(files.runId, runId), eq(files.artifactKind, kind)));
          if (existing) {
            if (existing.sha256 !== upload.sha256) throw new ORPCError("CONFLICT");
            return { id: existing.id };
          }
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
          artifactKind: preview ? null : kind,
          kind: preview ? "preview_asset" : "artifact_blob",
          expiresAt: entitlement.expiresAt,
        });
        if (entitlement.metered)
          await recordUpload(tx, scope.workspaceId, scope.uploaderId, upload.sizeBytes);
        return { id };
      });
    } catch (error) {
      if (stored) await adapter.delete(id).catch(() => {});
      throw error;
    }
  });
}
