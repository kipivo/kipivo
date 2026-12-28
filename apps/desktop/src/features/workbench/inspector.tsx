import {
  Bot,
  CalendarClock,
  Check,
  ChevronRight,
  FileDiff,
  FolderOpen,
  LockKeyhole,
  PanelRightClose,
  ShieldCheck,
  Files,
  Undo2,
} from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import { assistantCopyKeys } from "../../app/assistant-presets.js";
import type { Workspace } from "../../app/controller.js";
import { Desktop } from "../../bindings.gen.js";
import { FileBrowser } from "./file-browser.js";

export function Inspector({ app }: { app: Workspace }) {
  const { state: s, t, busy } = app;
  const { projectPanel: panel } = app;
  const files = !!s.project && panel.tab === "files";
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = dialog.current;
    if (!el) return;
    el.showModal();
    return () => el.close();
  }, [panel.narrow]);
  const copy = assistantCopyKeys[app.assistantId];
  const mode = s.allowWrite ? t.workModeAuto : app.patch ? t.workModeReview : t.workModeAsk;
  const model = s.active.label || t.addModel;
  const writeFiles = s.lastWrite?.files.slice(0, 3) ?? [];
  const writeMore = (s.lastWrite?.files.length ?? 0) - writeFiles.length;
  const writeKindLabel = (kind: string) => {
    if (kind === "created") return t.changeAdded;
    if (kind === "deleted") return t.changeDeleted;
    return t.changeModified;
  };

  const content = (
    <section
      className={files ? "inspector-panel files-open" : "inspector-panel"}
      aria-label={t.inspectorTitle}
    >
      <div className="inspector-head">
        {s.project ? (
          <div className="inspector-tabs" role="group" aria-label={t.inspectorTitle}>
            <button aria-pressed={!files} onClick={() => panel.setTab("context")}>
              <Bot />
              {t.inspector}
            </button>
            <button aria-pressed={files} onClick={() => panel.setTab("files")}>
              <Files />
              {t.files.title}
            </button>
          </div>
        ) : (
          <div>
            <span>{t.inspector}</span>
            <strong>{t[copy.label]}</strong>
          </div>
        )}
        <button
          type="button"
          className="icon"
          aria-label={t.hideInspector}
          title={t.hideInspector}
          onClick={app.toggleInspector}
        >
          <PanelRightClose />
        </button>
      </div>

      {files && <FileBrowser key={s.projectId} app={app} />}
      <div className="inspector-scroll" hidden={files}>
        <section className="inspector-card inspector-assistant">
          <div className="inspector-card-icon">
            <Bot />
          </div>
          <div>
            <strong>{t[copy.label]}</strong>
            <p>{t[copy.hint]}</p>
          </div>
        </section>

        <section className="inspector-card inspector-details">
          <div className="inspector-detail-row">
            <FolderOpen />
            <span>
              <small>{t.inspectorProject}</small>
              <strong>{s.project || t.noProjectSelected}</strong>
            </span>
          </div>
          <div className="inspector-detail-row">
            <Bot />
            <span>
              <small>{t.inspectorModel}</small>
              <strong>{model}</strong>
            </span>
          </div>
          <div className="inspector-detail-row">
            {s.allowWrite ? <ShieldCheck /> : <LockKeyhole />}
            <span>
              <small>{t.workMode}</small>
              <strong>{mode}</strong>
            </span>
          </div>
        </section>

        <div className="inspector-actions">
          <button
            type="button"
            disabled={busy || !s.project}
            onClick={() => app.openOverlay("changes")}
          >
            <FileDiff />
            <span>
              <strong>{t.changes}</strong>
              <small>{t.inspectorChangesHint}</small>
            </span>
            <ChevronRight />
          </button>
          <button
            type="button"
            disabled={busy || s.account.status === "offline"}
            onClick={() => app.openOverlay("tasks")}
          >
            <CalendarClock />
            <span>
              <strong>{t.activity}</strong>
              <small>{t.inspectorTasksHint}</small>
            </span>
            <ChevronRight />
          </button>
          <button type="button" disabled={busy} onClick={() => app.openPanel("access")}>
            <ShieldCheck />
            <span>
              <strong>{t.rights}</strong>
              <small>{t.inspectorPermissionsHint}</small>
            </span>
            <ChevronRight />
          </button>
        </div>

        {s.lastWrite && (
          <section
            className="inspector-card inspector-write"
            aria-label={s.lastWrite.manual ? t.files.lastSave : t.autoWrites}
          >
            <div className="inspector-card-title">
              <strong>
                {s.lastWrite.undone
                  ? t.undone
                  : s.lastWrite.manual
                    ? t.files.lastSave
                    : t.autoWrites}
              </strong>
              {!s.lastWrite.undone && <Check />}
            </div>
            <p>{s.lastWrite.manual ? t.files.undoHint : t.autoWritesHint}</p>
            {!s.lastWrite.undone && (
              <button
                className="secondary"
                disabled={busy}
                onClick={() =>
                  void app.action((state) => Desktop.undoWrites(state.revision, s.lastWrite!.id))
                }
              >
                <Undo2 />
                {t.undoWrites}
              </button>
            )}
            <ul>
              {writeFiles.map((file) => (
                <li key={file.path}>
                  <code>{writeKindLabel(file.kind)}</code>
                  <span>{file.path}</span>
                </li>
              ))}
              {writeMore > 0 && (
                <li className="inspector-write-more">{t.autoWritesMore(writeMore)}</li>
              )}
            </ul>
          </section>
        )}
      </div>
    </section>
  );

  if (!panel.narrow) return content;
  return (
    <dialog
      className="inspector-drawer"
      aria-label={t.inspectorTitle}
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        panel.closeDrawer();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) panel.closeDrawer();
      }}
    >
      {content}
    </dialog>
  );
}
