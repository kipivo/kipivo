import type { DatabaseSync } from "node:sqlite";
import type {
  ReviewComment,
  ReviewCommentStatus,
  ResolveReviewCommentInput,
} from "@kipivo/protocol/domain";
import type { SearchStore } from "./search-store.js";

export class ReviewStore {
  constructor(
    private readonly db: DatabaseSync,
    private readonly search: Pick<SearchStore, "upsert">,
  ) {}

  insert(comment: ReviewComment): void {
    this.db
      .prepare(
        `INSERT INTO review_comments (
          id, workspace_id, run_id, file, line_start,
          line_end, hunk_hash, body, status, author_device_id,
          created_at, resolved_at, version
        ) VALUES (
          :id, :workspaceId, :runId, :file, :lineStart,
          :lineEnd, :hunkHash, :body, :status, :authorDeviceId,
          :createdAt, :resolvedAt, :version
        )`,
      )
      .run({
        id: comment.id,
        workspaceId: comment.workspaceId,
        runId: comment.runId,
        file: comment.file,
        lineStart: comment.lineStart,
        lineEnd: comment.lineEnd,
        hunkHash: comment.hunkHash,
        body: comment.body,
        status: comment.status,
        authorDeviceId: comment.authorDeviceId,
        createdAt: comment.createdAt,
        resolvedAt: comment.resolvedAt ?? null,
        version: comment.version,
      });
    this.search.upsert({
      entityType: "review_comment",
      entityId: comment.id,
      workspaceId: comment.workspaceId,
      title: `${comment.file}:${comment.lineStart}-${comment.lineEnd}`,
      body: comment.body,
    });
  }

  get(id: string): ReviewComment | null {
    const row = this.db.prepare("SELECT * FROM review_comments WHERE id = ?").get(id) as
      | ReviewCommentRow
      | undefined;
    return row ? mapReviewCommentRow(row) : null;
  }

  list(runId: string): ReviewComment[] {
    const rows = this.db
      .prepare("SELECT * FROM review_comments WHERE run_id = ? ORDER BY created_at ASC, id ASC")
      .all(runId) as unknown as ReviewCommentRow[];
    return rows.map(mapReviewCommentRow);
  }

  resolve({ id, expectedVersion, resolvedAt }: ResolveReviewCommentInput): ReviewComment | null {
    const result = this.db
      .prepare(
        `UPDATE review_comments
         SET status = 'resolved', resolved_at = :resolvedAt, version = version + 1
         WHERE id = :id AND version = :expectedVersion AND status = 'open'`,
      )
      .run({ resolvedAt, id, expectedVersion });
    if (result.changes === 0) return null;
    return this.get(id);
  }
}
interface ReviewCommentRow {
  id: string;
  workspace_id: string;
  run_id: string;
  file: string;
  line_start: number;
  line_end: number;
  hunk_hash: string;
  body: string;
  status: ReviewCommentStatus;
  author_device_id: string;
  created_at: string;
  resolved_at: string | null;
  version: number;
}

function mapReviewCommentRow(row: ReviewCommentRow): ReviewComment {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    runId: row.run_id,
    file: row.file,
    lineStart: row.line_start,
    lineEnd: row.line_end,
    hunkHash: row.hunk_hash,
    body: row.body,
    status: row.status,
    authorDeviceId: row.author_device_id,
    createdAt: row.created_at,
    ...(row.resolved_at ? { resolvedAt: row.resolved_at } : {}),
    version: row.version,
  };
}
