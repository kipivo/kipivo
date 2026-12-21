import { displayFile, type PromptImage } from "../../lib/agent.ts";
import type { ContextPart } from "./tasks.ts";

export type Attachment = ContextPart | { kind: "image"; name: string; image: PromptImage };

async function imagePart(file: File): Promise<PromptImage> {
  if (file.size > 8 * 1024 * 1024) throw "large";
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) throw "unreadable";
    let scale = Math.min(1, 1440 / Math.max(bitmap.width, bitmap.height));
    for (let i = 0; i < 6; i++) {
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const data = canvas.toDataURL("image/jpeg", 0.85).split(",")[1];
      if (data && data.length <= 76_000) return { type: "image", mimeType: "image/jpeg", data };
      scale *= 0.72;
    }
    throw "large";
  } finally {
    bitmap.close();
  }
}

export async function readAttachment(file: File): Promise<Attachment> {
  const name = displayFile(file.name);
  if (!name || name.includes("/")) throw "private";
  if (["image/png", "image/jpeg", "image/webp"].includes(file.type))
    return { kind: "image", name, image: await imagePart(file) };
  if (file.size > 48_000) throw "large";
  const text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
  if (!text.trim() || [...text].some((c) => c.charCodeAt(0) < 32 && !"\n\t\r".includes(c)))
    throw "unreadable";
  if (text.length > 12_000) throw "large";
  return { kind: "file", name, text };
}

export function attachmentIssue(
  parts: Attachment[],
  images: boolean,
): "attachments.large" | "attachments.limit" | "attachments.unsupported" | null {
  if (parts.length > 8 || parts.filter((p) => p.kind === "image").length > 1)
    return "attachments.limit";
  if (parts.some((p) => p.kind === "image") && !images) return "attachments.unsupported";
  if (parts.reduce((size, p) => size + (p.kind === "image" ? 0 : p.text.length), 0) > 12_000)
    return "attachments.large";
  return null;
}
