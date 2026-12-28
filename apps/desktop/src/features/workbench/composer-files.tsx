import { File, Paperclip, X } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { mentionAt, referenceKey, referenceLabel } from "../../app/chat-drafts.js";
import type { Workspace } from "../../app/controller.js";
import { Desktop } from "../../bindings.gen.js";
import { errorKey } from "../../i18n/index.js";
import { useFilePage } from "./use-file-page.js";

export function useMentions(app: Workspace) {
  const { state, input, draft, t, drafts } = app;
  const [active, setActive] = useState(0);
  const [hidden, hide] = useState("");
  const [focused, focus] = useState(false);
  const [adding, setAdding] = useState(false);
  const { start, end } = drafts.current;
  const token = start === end && state.project ? mentionAt(draft, end) : undefined;
  const key = JSON.stringify([drafts.key, draft, start, end, state.revision]);
  const current = useRef(key);
  const visible = !!token && hidden !== key && focused;
  const { page, error, loading } = useFilePage(
    state.revision,
    visible ? { mode: "name", query: token?.query } : undefined,
  );
  const choices = page?.entries.slice(0, 7) ?? [];
  useEffect(() => {
    current.current = key;
    setActive(0);
    hide("");
  }, [key]);
  useEffect(
    () => () => {
      current.current = "";
    },
    [],
  );
  useEffect(() => {
    if (visible) document.getElementById("mention-" + active)?.scrollIntoView({ block: "nearest" });
  }, [active, visible, choices.length]);
  async function add(index: number) {
    const item = choices[index];
    if (!item || !token || adding) return;
    setAdding(true);
    try {
      const f = await Desktop.projectFile(state.revision, item.path);
      if (current.current !== key || input.current?.value !== draft) return;
      const error = await app.attach(
        [{ path: f.path, version: f.version, start: 0, end: 0 }],
        token,
      );
      if (error) {
        if (error === "REFERENCE_LIMIT") app.projectPanel.files({ path: f.path, mode: "source" });
        app.fail(error);
      }
      hide(key);
    } catch (reason) {
      if (current.current === key) app.fail(errorKey(reason));
    } finally {
      setAdding(false);
    }
  }
  function handle(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (!visible) return false;
    if (e.key === "Escape") {
      hide(key);
    } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      if (!choices.length) return false;
      setActive((i) => (i + (e.key === "ArrowUp" ? -1 : 1) + choices.length) % choices.length);
    } else if ((e.key === "Enter" && !e.shiftKey) || (e.key === "Tab" && choices.length)) {
      void add(active);
    } else return false;
    e.preventDefault();
    e.stopPropagation();
    return true;
  }
  const popup = visible ? (
    <div className="mention-menu" id="mention-list" role="listbox" aria-label={t.files.title}>
      {choices.map(({ path }, i) => (
        <button
          id={"mention-" + i}
          type="button"
          role="option"
          aria-selected={i === active}
          tabIndex={-1}
          key={path}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => void add(i)}
        >
          <File />
          <span>
            <strong>{path.split("/").at(-1)}</strong>
            <small>{path}</small>
          </span>
        </button>
      ))}
      {!choices.length && (
        <div className="file-empty">
          {error ? t.errors[error] : loading ? t.working : t.files.noMatches}
        </div>
      )}
    </div>
  ) : null;
  return {
    handle,
    popup,
    focus,
    visible,
    option: visible && choices[active] ? "mention-" + active : undefined,
  };
}

export function ComposerFiles({ app }: { app: Workspace }) {
  const { references, t, drafts } = app;
  if (!references.length) return null;
  return (
    <div className="compose-references" aria-label={t.files.references}>
      {references.map((ref, i) => (
        <div key={referenceKey(ref)} className="file-chip">
          <button type="button" title={referenceLabel(ref)} onClick={() => app.openReference(ref)}>
            <Paperclip />
            <span>
              {ref.taskId ? t.files.copy + " · " : ""}
              {ref.side ? (ref.side === "before" ? t.before : t.after) + " · " : ""}
              {referenceLabel(ref)}
              {ref.header ? " + " + t.files.header : ""}
            </span>
          </button>
          <button
            type="button"
            aria-label={t.files.removeReference + " " + ref.path}
            disabled={app.busy}
            onClick={() =>
              drafts.update((d) => ({ ...d, references: d.references.filter((_, n) => n !== i) }))
            }
          >
            <X />
          </button>
        </div>
      ))}
      <small>
        {t.files.sendHint} {app.remaining >= 0 && t.files.remaining(app.remaining)}
      </small>
    </div>
  );
}
