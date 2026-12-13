import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export interface StoredArtifactBlob {
  sha256: string;
  byteSize: number;
  objectPath: string;
}

export class LocalFsStorage {
  readonly #rootDir: string;
  readonly #transcriptsDir: string;
  readonly #objectsDir: string;
  readonly #stagingDir: string;

  constructor(rootDir: string) {
    this.#rootDir = rootDir;
    this.#transcriptsDir = path.join(rootDir, "transcripts");
    this.#objectsDir = path.join(rootDir, "objects");
    this.#stagingDir = path.join(rootDir, "staging");
    fs.mkdirSync(this.#transcriptsDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(this.#objectsDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(this.#stagingDir, { recursive: true, mode: 0o700 });
  }

  get rootDir(): string {
    return this.#rootDir;
  }

  appendTranscriptLine(workspaceId: string, runId: string, entry: Record<string, unknown>): void {
    const wsDir = path.join(this.#transcriptsDir, sanitizeSegment(workspaceId));
    fs.mkdirSync(wsDir, { recursive: true, mode: 0o700 });
    const filePath = path.join(wsDir, `${sanitizeSegment(runId)}.jsonl`);
    fs.appendFileSync(filePath, `${JSON.stringify(entry)}\n`, { encoding: "utf8", mode: 0o600 });
  }

  // Publish one directory on the same filesystem while the SQLite transaction is open.
  // Never merge into or remove a pre-existing workspace's transcripts.
  stageTranscripts(workspaceId: string, entries: Map<string, Record<string, unknown>[]>) {
    const target = path.join(this.#transcriptsDir, sanitizeSegment(workspaceId));
    const staging = fs.mkdtempSync(path.join(this.#stagingDir, "restore-"));
    let published = false;
    const rollback = () =>
      fs.rmSync(published ? target : staging, { recursive: true, force: true });
    try {
      for (const [runId, lines] of entries) {
        const file = path.join(staging, sanitizeSegment(runId) + ".jsonl");
        const fd = fs.openSync(file, "wx", 0o600);
        try {
          for (const line of lines) fs.writeFileSync(fd, JSON.stringify(line) + "\n");
        } finally {
          fs.closeSync(fd);
        }
      }
    } catch (error) {
      rollback();
      throw error;
    }
    return {
      publish() {
        if (fs.existsSync(target)) throw new Error("Workspace transcript directory already exists");
        fs.renameSync(staging, target);
        published = true;
      },
      rollback,
    };
  }

  readTranscriptLines(workspaceId: string, runId: string): Record<string, unknown>[] {
    const filePath = path.join(
      this.#transcriptsDir,
      sanitizeSegment(workspaceId),
      `${sanitizeSegment(runId)}.jsonl`,
    );
    if (!fs.existsSync(filePath)) return [];
    const content = fs.readFileSync(filePath, "utf8");
    return content
      .split("\n")
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  }

  storeArtifactBytes(data: Uint8Array, expectedSha256?: string): StoredArtifactBlob {
    const tempPath = path.join(this.#stagingDir, `tmp-${randomUUID()}`);
    fs.writeFileSync(tempPath, data, { mode: 0o600 });

    const sha256 = createHash("sha256").update(data).digest("hex");
    if (expectedSha256 && sha256 !== expectedSha256) {
      fs.rmSync(tempPath, { force: true });
      throw new Error(`Artifact digest mismatch: expected ${expectedSha256}, got ${sha256}`);
    }

    const bucketDir = path.join(this.#objectsDir, sha256.slice(0, 2));
    fs.mkdirSync(bucketDir, { recursive: true, mode: 0o700 });
    const objectPath = path.join(bucketDir, sha256);

    if (fs.existsSync(objectPath)) {
      fs.rmSync(tempPath, { force: true });
    } else {
      fs.renameSync(tempPath, objectPath);
    }

    return {
      sha256,
      byteSize: data.byteLength,
      objectPath,
    };
  }

  readArtifactBytes(sha256: string): Buffer | null {
    if (!/^[0-9a-f]{64}$/.test(sha256)) {
      throw new Error(`Invalid artifact sha256: ${sha256}`);
    }
    const objectPath = path.join(this.#objectsDir, sha256.slice(0, 2), sha256);
    if (!fs.existsSync(objectPath)) return null;
    return fs.readFileSync(objectPath);
  }

  gcOrphanedStaging(): number {
    if (!fs.existsSync(this.#stagingDir)) return 0;
    let removed = 0;
    for (const entry of fs.readdirSync(this.#stagingDir)) {
      fs.rmSync(path.join(this.#stagingDir, entry), { recursive: true, force: true });
      removed += 1;
    }
    return removed;
  }
}

function sanitizeSegment(value: string): string {
  const cleaned = value.replace(/[^a-zA-Z0-9._-]/g, "_");
  if (cleaned.length === 0 || cleaned === "." || cleaned === "..") {
    throw new Error(`Invalid path segment: ${value}`);
  }
  return cleaned;
}
