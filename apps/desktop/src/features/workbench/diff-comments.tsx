import { MessageSquarePlus, Pencil, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { referenceLabel, referenceKey, mergeReferences } from "../../app/chat-drafts.js";
import type { Workspace } from "../../app/controller.js";
import type { Comparison, FileReference } from "../../bindings.gen.js";
import { Dialog } from "../../components/dialog.js";
import { diffCoordinates, diffReference } from "./file-format.js";

export function CommentEditor({
  app,
  target,
  close,
}: {
  app: Workspace;
  target: FileReference;
  close: () => void;
}) {
  const { t, drafts } = app;
  const key = referenceKey(target);
  const old = drafts.current.comments.find((c) => referenceKey(c.ref) === key);
  const [note, set] = useState(old?.note ?? "");
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => input.current?.focus(), []);
  function confirm() {
    if (!note.trim()) return;
    drafts.update((d) => {
      const comments = d.comments.filter((c) => referenceKey(c.ref) !== key);
      return { ...d, comments: [...comments, { ref: target, note: note.trim() }] };
    });
    close();
  }
  return createPortal(
    <Dialog title={t.files.comment} compact closeLabel={t.close} close={close}>
      <div className="modal-body stack note-editor">
        <strong>
          {referenceLabel(target)} · {target.side === "before" ? t.before : t.after}
        </strong>
        <textarea
          ref={input}
          value={note}
          maxLength={1500}
          aria-label={t.files.comment}
          onChange={(e) => set(e.target.value)}
          onKeyDown={(e) => {
            if (!e.nativeEvent.isComposing && e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              confirm();
            }
          }}
        />
        <div className="buttons">
          <button className="secondary" onClick={close}>
            {t.cancel}
          </button>
          <button
            className="primary"
            data-test="note-add"
            disabled={!note.trim()}
            onClick={confirm}
          >
            {t.files.keepNote}
          </button>
        </div>
      </div>
    </Dialog>,
    document.body,
  );
}

export function DiffLines({
  app,
  view,
  taskId,
}: {
  app: Workspace;
  view: Comparison;
  taskId?: string;
}) {
  const [target, set] = useState<FileReference>();
  const { t, drafts, diffTarget } = app;
  const comments = drafts.current.comments;
  const rows = useMemo(() => diffCoordinates(view.diff), [view.diff]);
  const selected = useRef<HTMLSpanElement>(null);
  const keys = new Set(comments.map((c) => referenceKey(c.ref)));
  useEffect(() => {
    selected.current?.scrollIntoView({ block: "center" });
  }, [view, diffTarget]);
  return (
    <>
      {rows.map((row, i) => {
        const ref = diffReference(row, view.path, view.stamp, taskId);
        const noted = !!ref && keys.has(referenceKey(ref));
        const match = !!ref && diffTarget && referenceKey(diffTarget) === referenceKey(ref);
        return (
          <span
            className={row.style + " diff-row"}
            key={i}
            data-target={!!match}
            ref={match ? selected : undefined}
          >
            {ref && (
              <button
                type="button"
                className="line-note"
                data-noted={noted}
                title={t.files.comment + " · " + row.line}
                aria-label={
                  t.files.comment +
                  " · " +
                  (ref.side === "before" ? t.before : t.after) +
                  " " +
                  row.line
                }
                onClick={() => set(ref)}
              >
                {noted ? <Pencil /> : <MessageSquarePlus />}
              </button>
            )}
            {row.text}
            {"\n"}
          </span>
        );
      })}
      {target && <CommentEditor app={app} target={target} close={() => set(undefined)} />}
    </>
  );
}

export function CommentShelf({ app }: { app: Workspace }) {
  const { t, drafts, references } = app;
  const [target, set] = useState<FileReference>();
  const [problem, setProblem] = useState<keyof typeof t.errors>();
  const comments = drafts.current.comments;
  useEffect(() => setProblem(undefined), [comments, references, drafts.current.text]);
  if (!comments.length) return null;
  const over =
    mergeReferences(
      references,
      comments.map((c) => c.ref),
    ).length > app.state.promptLimits.references;
  return (
    <div className="comment-shelf">
      <div>
        {comments.map(({ ref, note }, index) => (
          <div key={referenceKey(ref)} className="file-chip">
            <button title={note} onClick={() => set(ref)}>
              <Pencil />
              <span>
                {referenceLabel(ref)} · {note}
              </span>
            </button>
            <button
              aria-label={t.files.removeNote}
              disabled={app.busy}
              onClick={() =>
                drafts.update((d) => ({ ...d, comments: d.comments.filter((_, i) => index !== i) }))
              }
            >
              <X />
            </button>
          </div>
        ))}
      </div>
      {over ? (
        <small role="alert">{t.errors.REFERENCE_LIMIT}</small>
      ) : (
        problem && (
          <small role="alert">
            {problem === "REFERENCE_LIMIT" ? app.referenceLimit : t.errors[problem]}
          </small>
        )
      )}
      <button
        className="primary"
        data-test="notes-compose"
        disabled={over || app.busy}
        onClick={async () => setProblem(await app.collectComments())}
      >
        {t.files.toDraft(comments.length)}
      </button>
      {target && <CommentEditor app={app} target={target} close={() => set(undefined)} />}
    </div>
  );
}
