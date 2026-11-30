import { z } from "zod";
import { id } from "./run";

export const maxFileBytes = 25 * 1024 * 1024;
export const maxRunAttachmentBytes = 64 * 1024 * 1024;
export const maxAttachmentCount = 16;
export const fileIds = z
  .array(id)
  .max(maxAttachmentCount)
  .refine((ids) => new Set(ids.map((id) => id.toLowerCase())).size === ids.length);
export const attachmentMime = z.enum([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "application/pdf",
  "application/json",
  "text/plain",
  "text/markdown",
  "text/csv",
  "text/x-diff",
]);
export const maxPreviewAssetBytes = 5 * 1024 * 1024;
export const maxPreviewAssets = 10;
export const previewAssetMime = z.enum(["image/png", "image/jpeg", "image/webp"]);
export const fileKind = z.enum(["attachment", "artifact_blob", "preview_asset"]);
export const fileMetadata = z.strictObject({
  id,
  filename: z.string(),
  mimeType: attachmentMime,
  sizeBytes: z.number().int().positive(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  kind: fileKind,
});
export type FileMetadata = z.infer<typeof fileMetadata>;

export const fileLibraryItem = fileMetadata.extend({
  runId: id.nullable(),
  createdAt: z.iso.datetime(),
  expiresAt: z.iso.datetime().nullable(),
});

export const maxVoiceBytes = 10 * 1024 * 1024;
export const maxVoiceDurationMs = 120_000;
export const voiceMime = z.enum([
  "audio/m4a",
  "audio/mp4",
  "audio/webm",
  "audio/mpeg",
  "audio/wav",
]);
export const transcriptionResult = z.strictObject({
  text: z.string().max(32_000),
  durationMs: z.number().int().positive().max(maxVoiceDurationMs).optional(),
});
export const transcriptionCapability = z.strictObject({ transcriptionEnabled: z.boolean() });
