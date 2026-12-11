import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { MEMORY_FILE_NAMES, type MemoryFileKind } from "./memory.js";
import type { HistoryRunRecord } from "./types.js";

export interface ReadMemoryFileResult {
  filePath: string;
  text: string | null;
  updatedAt: string | null;
}

/**
 * Reads a private memory file (AGENT.md / USER.md / MEMORY.md) from a workspace directory.
 * Returns null text when absent without creating files on disk.
 */
export function readMemoryFile(workspaceDir: string, kind: MemoryFileKind): ReadMemoryFileResult {
  const filePath = path.join(workspaceDir, MEMORY_FILE_NAMES[kind]);
  if (!fs.existsSync(filePath)) {
    return { filePath, text: null, updatedAt: null };
  }
  const stat = fs.statSync(filePath);
  const text = fs.readFileSync(filePath, "utf8");
  return {
    filePath,
    text,
    updatedAt: stat.mtime.toISOString(),
  };
}

/**
 * Atomically writes a private (0o600) text file via temp-file + rename so readers never observe partial writes.
 */
export function writePrivateFileAtomic(filePath: string, content: string): string {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tempPath = path.join(dir, `.${path.basename(filePath)}.tmp-${randomUUID()}`);
  fs.writeFileSync(tempPath, content, { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tempPath, filePath);
  return filePath;
}

export function writeMemoryFile(
  workspaceDir: string,
  kind: MemoryFileKind,
  content: string,
): string {
  const filePath = path.join(workspaceDir, MEMORY_FILE_NAMES[kind]);
  return writePrivateFileAtomic(filePath, content);
}

interface ArchivedTranscriptState {
  fileDigest: string;
  runs: Array<{ runId: string; revision: number }>;
}

const transcriptArchiveCache = new Map<string, ArchivedTranscriptState>();

function computeFileDigest(filePath: string): string | null {
  if (!fs.existsSync(filePath)) return null;
  const bytes = fs.readFileSync(filePath);
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * Incrementally publishes conversation run history to `<workspaceDir>/conversations/<conversationId>.jsonl`:
 * - Unchanged runs + unchanged file digest: no-op (`mode: "reused"`).
 * - Append-only new runs on matching prefix: appends only new JSONL lines (`mode: "appended"`).
 * - Revised, reordered, shortened, or externally modified file: atomic full rewrite (`mode: "rewritten"`).
 */
export function publishConversationTranscript(
  workspaceDir: string,
  conversationId: string,
  runs: readonly HistoryRunRecord[],
): { filePath: string; mode: "reused" | "appended" | "rewritten"; bytesWritten: number } {
  const safeId = conversationId.replace(/[^a-zA-Z0-9._-]/g, "_");
  const filePath = path.join(workspaceDir, "conversations", `${safeId}.jsonl`);
  const prev = transcriptArchiveCache.get(filePath);
  const currentDigest = computeFileDigest(filePath);

  const prefixMatches =
    prev !== undefined &&
    currentDigest !== null &&
    currentDigest === prev.fileDigest &&
    prev.runs.length <= runs.length &&
    prev.runs.every(
      (entry, i) => entry.runId === runs[i]!.runId && entry.revision === runs[i]!.revision,
    );

  if (prefixMatches && prev.runs.length === runs.length) {
    return { filePath, mode: "reused", bytesWritten: 0 };
  }

  if (prefixMatches && prev.runs.length < runs.length) {
    const suffix = runs
      .slice(prev.runs.length)
      .map((r) => `${JSON.stringify(r)}\n`)
      .join("");
    fs.appendFileSync(filePath, suffix, { encoding: "utf8", mode: 0o600 });
    const nextDigest = computeFileDigest(filePath)!;
    transcriptArchiveCache.set(filePath, {
      fileDigest: nextDigest,
      runs: runs.map((r) => ({ runId: r.runId, revision: r.revision })),
    });
    return { filePath, mode: "appended", bytesWritten: Buffer.byteLength(suffix, "utf8") };
  }

  const fullText = runs.map((r) => `${JSON.stringify(r)}\n`).join("");
  writePrivateFileAtomic(filePath, fullText);
  const nextDigest = computeFileDigest(filePath)!;
  transcriptArchiveCache.set(filePath, {
    fileDigest: nextDigest,
    runs: runs.map((r) => ({ runId: r.runId, revision: r.revision })),
  });
  return { filePath, mode: "rewritten", bytesWritten: Buffer.byteLength(fullText, "utf8") };
}
