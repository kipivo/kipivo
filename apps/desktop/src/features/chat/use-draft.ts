import { useCallback, useRef, useState } from "react";
import { attachmentIssue, readAttachment, type Attachment } from "./attachments.js";

export type Draft = { text: string; parts: Attachment[]; review: boolean };

export function useDraft(images: boolean) {
  const [draft, setDraft] = useState<Draft>({ text: "", parts: [], review: false });
  const [error, setError] = useState<
    "attachments.private" | "attachments.large" | "attachments.unreadable" | null
  >(null);
  const revision = useRef(0);
  const pending = useRef(0);
  const [reading, setReading] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);

  const edit = useCallback((update: (d: Draft) => Draft) => {
    revision.current++;
    setDraft(update);
    setError(null);
    input.current?.focus();
  }, []);
  function replace(next?: Draft) {
    pending.current++;
    setReading(false);
    edit(() => next ?? { text: "", parts: [], review: false });
  }
  const add = useCallback(
    (...parts: Attachment[]) => {
      edit((d) => ({ ...d, parts: [...d.parts, ...parts].slice(0, 9) }));
    },
    [edit],
  );
  async function attach(files: File[]) {
    if (!files.length || reading) return;
    if (files.length + draft.parts.length > 8) {
      setError("attachments.large");
      return;
    }
    const id = ++pending.current;
    setReading(true);
    try {
      const parts = await Promise.all(files.map(readAttachment));
      if (pending.current === id) add(...parts);
    } catch (reason) {
      if (pending.current === id)
        setError(
          reason === "private"
            ? "attachments.private"
            : reason === "large"
              ? "attachments.large"
              : "attachments.unreadable",
        );
    } finally {
      if (pending.current === id) setReading(false);
    }
  }
  const issue = attachmentIssue(draft.parts, images);
  return {
    draft,
    input,
    reading,
    revision,
    replace,
    edit,
    attach,
    add,
    issue,
    error: issue ?? error,
    clearError: () => setError(null),
    remove: (index: number) =>
      edit((d) => ({ ...d, parts: d.parts.filter((_, i) => i !== index) })),
    toggleReview: () => edit((d) => ({ ...d, review: !d.review })),
  };
}
