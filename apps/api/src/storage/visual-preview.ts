import { visualPreviewManifest } from "@kipivo/protocol";
import { and, eq, gt, inArray } from "drizzle-orm";
import type { Tx } from "@kipivo/db/factory";
import { artifacts, files } from "@kipivo/db/schema";

function parseManifest(content: string) {
  try {
    return visualPreviewManifest.parse(JSON.parse(content));
  } catch {
    return undefined;
  }
}

export async function validVisualPreview(tx: Tx, runId: string, content: string) {
  // All 10 labels and 10 UUIDs fit within this bound even after escaping JSON.
  if (content.length > 16_000) return false;
  const manifest = parseManifest(content);
  if (!manifest?.items.length) return false;
  const ids = manifest.items.flatMap(({ beforeFileId, afterFileId }) =>
    [beforeFileId, afterFileId].filter((id) => id !== undefined),
  );
  const assets = await tx
    .select({ id: files.id })
    .from(files)
    .where(
      and(
        eq(files.runId, runId),
        eq(files.kind, "preview_asset"),
        gt(files.expiresAt, new Date()),
        inArray(files.id, ids),
      ),
    )
    .for("key share");
  return assets.length === ids.length;
}

export async function detachExpiredPreviewAssets(
  tx: Tx,
  expired: readonly { id: string; runId: string }[],
) {
  if (!expired.length) return;
  const ids = new Set(expired.map(({ id }) => id));
  const runIds = [...new Set(expired.map(({ runId }) => runId))];
  const previews = await tx
    .select({ runId: artifacts.runId, content: artifacts.content })
    .from(artifacts)
    .where(and(inArray(artifacts.runId, runIds), eq(artifacts.kind, "visual_preview")))
    .for("update");
  for (const { runId, content } of previews) {
    const manifest = parseManifest(content);
    if (!manifest) continue;
    const items = manifest.items.flatMap(({ label, beforeFileId, afterFileId }) => {
      const before = beforeFileId && !ids.has(beforeFileId.toLowerCase()) ? { beforeFileId } : {};
      const after = afterFileId && !ids.has(afterFileId.toLowerCase()) ? { afterFileId } : {};
      return before.beforeFileId || after.afterFileId ? [{ label, ...before, ...after }] : [];
    });
    const next = JSON.stringify({ items });
    if (next !== content)
      await tx
        .update(artifacts)
        .set({ content: next })
        .where(and(eq(artifacts.runId, runId), eq(artifacts.kind, "visual_preview")));
  }
}
