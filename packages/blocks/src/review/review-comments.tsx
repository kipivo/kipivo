import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { reviewCommentInput, type RpcInput, type RpcOutput } from "@kipivo/protocol";
import { Button, Textarea } from "@kipivo/ui";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { LineSelection } from "./diff-lines";

export type ReviewComment = NonNullable<RpcInput["runs"]["reject"]["inlineComments"]>[number];
export type ReviewCommentRecord = RpcOutput["runs"]["listReviewComments"][number];
export type CommentDraft = ReviewComment & { key: number };
export type CommentSelection = Omit<ReviewComment, "body"> & { key?: number; body?: string };

export function selectLine(line: LineSelection, extend: boolean, previous?: CommentSelection) {
  const sameSide = previous?.filePath === line.filePath && previous.side === line.side;
  return {
    filePath: line.filePath,
    side: line.side,
    lineStart: extend && sameSide ? Math.min(previous.lineStart, line.line) : line.line,
    lineEnd: extend && sameSide ? Math.max(previous.lineStart, line.line) : line.line,
  };
}

export function ReviewCommentEditor({
  selected,
  onSave,
  onCancel,
}: {
  selected: CommentSelection;
  onSave: (comment: ReviewComment) => void;
  onCancel: () => void;
}) {
  const { t } = useLocale();
  const [start, setStart] = useState(String(selected.lineStart));
  const [end, setEnd] = useState(String(selected.lineEnd));
  const [body, setBody] = useState(selected.body ?? "");
  const bodyField = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    bodyField.current?.focus();
  }, []);
  const candidate = reviewCommentInput.safeParse({
    filePath: selected.filePath,
    side: selected.side,
    lineStart: Number(start),
    lineEnd: Number(end),
    body,
  });
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (candidate.success) onSave(candidate.data);
  }
  return (
    <form
      className="grid gap-2 rounded-control border border-border bg-muted p-3"
      onSubmit={submit}
    >
      <p className="font-mono text-xs wrap-anywhere">
        {selected.filePath} · {t(selected.side === "old" ? m.reviewOld : m.reviewNew)}
      </p>
      <div className="grid grid-cols-2 gap-2">
        <label className="grid gap-1 text-xs font-semibold">
          {t(m.reviewLineStart)}
          <input
            type="number"
            className="min-w-0 rounded-control border border-border px-2 py-1"
            min={1}
            required
            value={start}
            onChange={(event) => setStart(event.target.value)}
          />
        </label>
        <label className="grid gap-1 text-xs font-semibold">
          {t(m.reviewLineEnd)}
          <input
            type="number"
            className="min-w-0 rounded-control border border-border px-2 py-1"
            min={start || 1}
            required
            value={end}
            onChange={(event) => setEnd(event.target.value)}
          />
        </label>
      </div>
      <label className="grid gap-1 text-sm font-semibold">
        {t(m.reviewCommentBody)}
        <Textarea
          ref={bodyField}
          rows={2}
          required
          value={body}
          onChange={(event) => setBody(event.target.value)}
          maxLength={reviewCommentInput.shape.body.maxLength ?? undefined}
        />
      </label>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" type="submit" variant="primary" disabled={!candidate.success}>
          {t(m.reviewSaveComment)}
        </Button>
        <Button size="sm" onClick={onCancel}>
          {t(m.reviewCancel)}
        </Button>
      </div>
    </form>
  );
}

export function ReviewCommentList({
  drafts,
  history,
  onEdit,
  onDelete,
}: {
  drafts: readonly CommentDraft[];
  history?: readonly ReviewCommentRecord[];
  onEdit: (comment: CommentDraft) => void;
  onDelete: (key: number) => void;
}) {
  const { t } = useLocale();
  return (
    <>
      {!!drafts.length && (
        <section className="grid gap-2">
          <h3 className="text-sm font-semibold">{t(m.reviewCommentDrafts)}</h3>
          <ul className="grid gap-2">
            {drafts.map((comment) => (
              <CommentItem key={comment.key} comment={comment}>
                <div className="flex flex-wrap gap-1">
                  <Button size="sm" variant="ghost" onClick={() => onEdit(comment)}>
                    {t(m.reviewEditComment)}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => onDelete(comment.key)}>
                    {t(m.reviewDeleteComment)}
                  </Button>
                </div>
              </CommentItem>
            ))}
          </ul>
        </section>
      )}
      {!!history?.length && (
        <section className="grid gap-2">
          <h3 className="text-sm font-semibold">{t(m.reviewCommentHistory)}</h3>
          <ul className="grid gap-2">
            {history.map((comment) => (
              <CommentItem key={comment.id} comment={comment} />
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

function CommentItem({ comment, children }: { comment: ReviewComment; children?: ReactNode }) {
  const { t } = useLocale();
  const { filePath, side, lineStart, lineEnd, body } = comment;
  return (
    <li className="grid gap-1 rounded-control border border-border p-2">
      <p className="font-mono text-xs wrap-anywhere text-muted-foreground">
        {filePath}:{lineStart}
        {lineEnd !== lineStart ? `–${lineEnd}` : ""} ·{" "}
        {t(side === "old" ? m.reviewOld : m.reviewNew)}
      </p>
      <p className="text-sm wrap-anywhere whitespace-pre-wrap">{body}</p>
      {children}
    </li>
  );
}
