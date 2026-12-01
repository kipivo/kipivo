import { recordUpload, uploadEntitlement } from "../billing/storage";
import { runnerArtifactKind, fileMetadata, id, maxFileBytes } from "@kipivo/protocol";
import { ORPCError } from "@orpc/server";
import { file } from "bun";
import { and, eq, gt, isNull, or } from "drizzle-orm";
import type { Hono } from "hono";
import { requireWorkspaceAccess, workspaceMembership } from "../access";
import type { Auth } from "../auth/auth";
import type { Db } from "@kipivo/db/factory";
import { files, workspaceMembers } from "@kipivo/db/schema";
import { authenticateUser } from "../rpc";
import type { StorageAdapter } from "./adapter";
import { uploadArtifact } from "./artifacts";
import { assignedAttachment } from "./attachments";
import { uploadFilename, withUpload } from "./upload";

const uploadableArtifact = runnerArtifactKind.exclude(["visual_preview"]);

export type StorageOptions = { adapter: StorageAdapter; limit?: number };

function parseId(value: string) {
  const parsed = id.safeParse(value);
  if (!parsed.success) throw new ORPCError("NOT_FOUND");
  return parsed.data;
}

export function mountFiles(
  app: Hono,
  db: Db,
  auth: Auth,
  { adapter, limit = maxFileBytes }: StorageOptions,
) {
  app.post("/api/files/:workspaceId", async (c) => {
    const uploaderId = await authenticateUser(auth, c.req.raw.headers);
    const workspaceId = parseId(c.req.param("workspaceId"));
    await requireWorkspaceAccess(db, uploaderId, workspaceId);
    const filename = uploadFilename(c.req.header("x-kipivo-filename"));
    const entitlement = await uploadEntitlement(db, workspaceId, limit);
    const metadata = await withUpload(c.req.raw, entitlement.limit, async ({ path, ...upload }) => {
      const fileId = Bun.randomUUIDv7();
      const row = { id: fileId, ...upload, filename, kind: "attachment" as const };
      try {
        await adapter.put(fileId, file(path));
        await db.transaction(async (tx) => {
          await tx.insert(files).values({
            ...row,
            workspaceId,
            uploaderId,
            storageKey: fileId,
            expiresAt: entitlement.expiresAt,
          });
          if (entitlement.metered) await recordUpload(tx, workspaceId, uploaderId, row.sizeBytes);
        });
      } catch (error) {
        await adapter.delete(fileId).catch(() => {});
        throw error;
      }
      return fileMetadata.parse(row);
    });
    c.header("Cache-Control", "private, no-store");
    return c.json(metadata, 201);
  });

  app.get("/api/runner/runs/:runId/files/:fileId", async (c) => {
    const row = await assignedAttachment(
      db,
      c.req.raw.headers,
      parseId(c.req.param("runId")),
      parseId(c.req.param("fileId")),
    );
    return downloadObject(adapter, row);
  });

  app.post("/api/runner/runs/:runId/artifacts/:kind", async (c) => {
    const kind = uploadableArtifact.safeParse(c.req.param("kind"));
    if (!kind.success) throw new ORPCError("NOT_FOUND");
    const metadata = await uploadArtifact(
      db,
      adapter,
      c.req.raw,
      parseId(c.req.param("runId")),
      kind.data,
      limit,
    );
    c.header("Cache-Control", "private, no-store");
    return c.json(metadata, 201);
  });
  app.post("/api/runner/runs/:runId/preview-assets", async (c) => {
    const metadata = await uploadArtifact(
      db,
      adapter,
      c.req.raw,
      parseId(c.req.param("runId")),
      "preview_asset",
      limit,
    );
    c.header("Cache-Control", "private, no-store");
    return c.json(metadata, 201);
  });
  async function ownedFile(rawId: string, headers: Headers) {
    const userId = await authenticateUser(auth, headers);
    const [row] = await db
      .select({ file: files })
      .from(files)
      .innerJoin(workspaceMembers, workspaceMembership(userId, files.workspaceId))
      .where(
        and(
          eq(files.id, parseId(rawId)),
          or(isNull(files.expiresAt), gt(files.expiresAt, new Date())),
        ),
      );
    if (!row) throw new ORPCError("NOT_FOUND");
    return row.file;
  }
  app.get("/api/files/:fileId", async (c) =>
    downloadObject(adapter, await ownedFile(c.req.param("fileId"), c.req.raw.headers)),
  );
  app.get("/api/files/:fileId/meta", async (c) => {
    const { id, filename, mimeType, sizeBytes, sha256, kind } = await ownedFile(
      c.req.param("fileId"),
      c.req.raw.headers,
    );
    c.header("Cache-Control", "private, no-store");
    return c.json(fileMetadata.parse({ id, filename, mimeType, sizeBytes, sha256, kind }));
  });
}

export function downloadObject(adapter: StorageAdapter, row: typeof files.$inferSelect) {
  const encoded = encodeURIComponent(row.filename).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16)}`,
  );
  return new Response(adapter.stream(row.storageKey), {
    headers: {
      "Cache-Control": "private, no-store",
      "Content-Type": row.mimeType,
      "Content-Length": String(row.sizeBytes),
      "Content-Disposition": `attachment; filename*=UTF-8''${encoded}`,
      "X-Content-Type-Options": "nosniff",
      "X-Kipivo-SHA256": row.sha256,
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  });
}
