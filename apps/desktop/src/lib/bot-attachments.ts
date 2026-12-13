import type { BotAttachment } from "@kipivo/protocol/domain";

function xml(raw: string) {
  if (/<!DOCTYPE|<!ENTITY/iu.test(raw)) throw new Error("Invalid document");
  const doc = new DOMParser().parseFromString(raw, "application/xml");
  if (doc.querySelector("parsererror")) throw new Error("Invalid XML");
  return doc;
}
function elements(parent: Document | Element, name: string) {
  return Array.from(parent.getElementsByTagNameNS("*", name));
}
async function office(bytes: Uint8Array, extension: string) {
  const { Unzip, UnzipInflate } = await import("fflate");
  const parts = new Map<string, string>();
  let decoded = 0,
    entries = 0;
  const expected =
    extension === "docx"
      ? /^word\/document\.xml$/u
      : extension === "pptx"
        ? /^ppt\/slides\/slide\d+\.xml$/u
        : /^xl\/(?:sharedStrings|worksheets\/sheet\d+)\.xml$/u;
  const archive = new Unzip((file) => {
    if (++entries > 2000) throw new Error("Archive limit");
    if (!expected.test(file.name)) return;
    const decoder = new TextDecoder();
    let raw = "";
    file.ondata = (error, chunk, final) => {
      if (error) throw error;
      decoded += chunk.length;
      if (decoded > 8 * 1024 * 1024) throw new Error("Document limit");
      raw += decoder.decode(chunk, { stream: !final });
      if (final) parts.set(file.name, raw);
    };
    file.start();
  });
  archive.register(UnzipInflate);
  for (let i = 0; i < bytes.length; i += 4096)
    archive.push(bytes.subarray(i, i + 4096), i + 4096 >= bytes.length);
  const strings = parts.get("xl/sharedStrings.xml");
  const shared = strings ? elements(xml(strings), "si").map((item) => item.textContent) : [];
  parts.delete("xl/sharedStrings.xml");
  let text = "";
  for (const name of [...parts.keys()].sort((a, b) =>
    a.localeCompare(b, "en", { numeric: true }),
  )) {
    const doc = xml(parts.get(name)!);
    if (extension === "xlsx") {
      for (const row of elements(doc, "row")) {
        for (const c of elements(row, "c")) {
          const value = elements(c, "v")[0]?.textContent ?? c.textContent ?? "";
          text += (c.getAttribute("t") === "s" ? (shared[Number(value)] ?? "") : value) + "\t";
          if (text.length >= 24000) return text;
        }
        text += "\n";
      }
    } else {
      for (const p of elements(doc, "p")) {
        text +=
          elements(p, "t")
            .map((t) => t.textContent)
            .join("") + "\n";
        if (text.length >= 24000) return text;
      }
    }
  }
  return text;
}
async function pdf(data: Uint8Array) {
  const [{ getDocument, GlobalWorkerOptions }, worker] = await Promise.all([
    import("pdfjs-dist"),
    import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
  ]);
  GlobalWorkerOptions.workerSrc = worker.default;
  const task = getDocument({ data, stopAtErrors: true, useSystemFonts: false });
  task.onPassword = () => {
    void task.destroy();
  };
  let text = "";
  try {
    const doc = await task.promise;
    for (let i = 1; i <= Math.min(60, doc.numPages) && text.length < 24000; i++) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      text += content.items.map((item) => ("str" in item ? item.str : "")).join(" ") + "\n";
      page.cleanup();
    }
  } finally {
    await task.destroy();
  }
  return text;
}
export async function readAttachment(file: File): Promise<BotAttachment> {
  if (file.size > 10 * 1024 * 1024 || file.name.length > 180) throw new Error("Size");
  const name = file.name;
  const extension = name.split(".").pop()?.toLowerCase() ?? "";
  if (/^image\/(jpeg|png|webp)$/u.test(file.type)) {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 1500 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const data = canvas.toDataURL("image/jpeg", 0.84).split(",")[1]!;
    if (!data || data.length > 2800000) throw new Error("Image");
    return { kind: "image", data, mimeType: "image/jpeg", name };
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const raw =
    extension === "pdf"
      ? await pdf(bytes)
      : ["docx", "xlsx", "pptx"].includes(extension)
        ? await office(bytes, extension)
        : ["txt", "md", "csv", "json"].includes(extension)
          ? new TextDecoder("utf-8", { fatal: true }).decode(bytes)
          : "";
  const text = raw.trim().slice(0, 24000);
  if (!text) throw new Error("Empty");
  return { kind: "document", name, text };
}
