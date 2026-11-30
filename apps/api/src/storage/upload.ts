import { attachmentMime } from "@kipivo/protocol";
import { ORPCError } from "@orpc/server";
import { CryptoHasher, file } from "bun";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import type { z } from "zod";
import { join } from "node:path";

export function uploadFilename(encoded: string | undefined) {
  try {
    const basename =
      decodeURIComponent(encoded ?? "")
        .split(/[\\/]/u)
        .at(-1) ?? "";
    const filename = basename.replace(/[\u0000-\u001f\u007f-\u009f]/gu, "_").trim();
    if (filename === "." || filename === ".." || filename.length === 0 || filename.length > 180) {
      throw new Error("Invalid file name");
    }
    return filename;
  } catch {
    throw new ORPCError("BAD_REQUEST");
  }
}

export async function withUpload<T, Mime extends string = typeof attachmentMime._output>(
  request: Request,
  limit: number,
  use: (upload: { path: string; sizeBytes: number; sha256: string; mimeType: Mime }) => Promise<T>,
  mimeSchema: z.ZodType<Mime> = attachmentMime as unknown as z.ZodType<Mime>,
  invalidMime: "UNSUPPORTED_MEDIA_TYPE" | "BAD_REQUEST" = "UNSUPPORTED_MEDIA_TYPE",
) {
  const mime = mimeSchema.safeParse(
    request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase(),
  );
  if (!mime.success) throw new ORPCError(invalidMime);
  if (Number(request.headers.get("content-length")) > limit)
    throw new ORPCError("PAYLOAD_TOO_LARGE");
  if (!request.body) throw new ORPCError("BAD_REQUEST");
  const directory = await mkdtemp(join(tmpdir(), "kipivo-upload-"));
  const path = join(directory, "body");
  try {
    const sink = file(path).writer();
    const reader = request.body.getReader();
    const hash = new CryptoHasher("sha256");
    let sizeBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        sizeBytes += value.byteLength;
        if (sizeBytes > limit) throw new ORPCError("PAYLOAD_TOO_LARGE");
        hash.update(value);
        sink.write(value);
        await sink.flush();
      }
      if (!sizeBytes) throw new ORPCError("BAD_REQUEST");
    } finally {
      void reader.cancel().catch(() => {});
      await sink.end();
    }
    return await use({ path, sizeBytes, sha256: hash.digest("hex"), mimeType: mime.data });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
