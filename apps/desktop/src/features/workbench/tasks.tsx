import {
  CalendarClock,
  CircleCheck,
  CirclePause,
  FileDiff,
  FolderOpen,
  Plus,
  RefreshCw,
  RotateCw,
  Square,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Workspace } from "../../app/controller.js";
import { requestId } from "../../app/request-id.js";
import { ruleFor } from "../../app/task-draft.js";
import { Desktop, type TaskList, type TaskRequest } from "../../bindings.gen.js";
import { Dialog } from "../../components/dialog.js";
import { errorKey } from "../../i18n/index.js";
import { ProjectChanges } from "./changes.js";
import { TaskEditor, type EditorSeed } from "./task-editor.js";
import {
  active,
  TaskTabs,
  taskExamples,
  Templates,
  Notifications,
  Routines,
  type TaskPage,
} from "./task-library.js";
import { Answer } from "./transcript.js";

export function Tasks({ app, close }: { app: Workspace; close: () => void }) {
  const { state: s, t, locale } = app;
  const [view, setView] = useState<TaskList>();
  const p = t.planner;
  const [page, setPage] = useState<TaskPage>(
    app.overlay === "notifications" ? "notifications" : "runs",
  );
  const [filter, setFilter] = useState("");
  const [editor, setEditor] = useState<EditorSeed | undefined>(app.taskDraft);
  const items = view?.items.filter((item) => !filter || item.routineId === filter) ?? [];
  const [review, setReview] = useState(app.taskTarget?.review ? app.taskTarget.id : "");
  const [retryProvider, setRetryProvider] = useState("");
  const [confirm, setConfirm] = useState<{ action: "pause" | "delete"; id: string }>();
  const [error, fail] = useState("");
  const [busy, setBusy] = useState(false);
  const sequence = useRef(0);
  const lock = useRef(false);
  const lastRequest = useRef(Promise.resolve());
  // A live update can arrive while a selection is still reading. Settling
  // the latest request must re-check the cursor even if its view was dropped.
  const [loading, setLoading] = useState(false);
  const selection = items.find((item) => item.id === view?.selected);
  const replacement =
    view?.needsProvider && s.profiles.some((p) => p.id === retryProvider) ? retryProvider : "";
  const label = (state: string) => t.taskState[state as keyof typeof t.taskState] ?? t.failed;
  const time = (v: number) =>
    new Date(v).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" });
  const request = useCallback(
    async (action: string, id = "", data?: Partial<TaskRequest>) => {
      if (lock.current) return;
      const serial = ++sequence.current;
      const mutation = action !== "list";
      if (mutation) {
        lock.current = true;
        setBusy(true);
      }
      // A newer selection can supersede an outstanding list request, but
      // must not race its host revision lock. Subscription updates never supersede clicks.
      const previous = lastRequest.current;
      const { promise, resolve } = Promise.withResolvers<void>();
      lastRequest.current = promise;
      setLoading(true);
      try {
        await previous;
        if (sequence.current !== serial) return;
        const key = mutation ? requestId() : undefined;
        const next = await Desktop.tasks(s.revision, {
          action,
          id,
          title: "",
          goal: "",
          provider: "",
          start: 0,
          worktree: false,
          locale,
          ...data,
          requestId: key,
        }).catch(async (reason) => {
          if (!key || errorKey(reason) !== "UNKNOWN") throw reason;
          const receipt = await Desktop.requestStatus(s.revision, key);
          if (receipt.state === "missing") throw reason;
          if (receipt.state !== "completed") throw new Error("REQUEST_UNCERTAIN");
          const saved = await Desktop.tasks(s.revision, {
            action: "list",
            id: receipt.taskStatus ? (receipt.resourceId ?? "") : "",
            title: "",
            goal: "",
            provider: "",
            start: 0,
            worktree: false,
            locale,
          });
          return { ...saved, receipt };
        });
        if (sequence.current !== serial) return;
        if (mutation || next.selected !== id || !next.needsProvider) setRetryProvider("");
        setView(next);
        fail("");
        if (mutation || id) setConfirm(undefined);
        return next;
      } catch (e) {
        if (sequence.current === serial) fail(t.errors[errorKey(e)]);
      } finally {
        resolve();
        if (lastRequest.current === promise) setLoading(false);
        if (mutation) {
          setBusy(false);
          lock.current = false;
        }
      }
    },
    [s.revision, locale, t],
  );
  const openedDraft = useRef(!!app.taskDraft);
  useEffect(() => {
    if (!openedDraft.current) void request("list", app.taskTarget?.id);
    return () => {
      sequence.current++;
    };
  }, [request, app.taskTarget?.id]);
  const live = app.projectPanel.index;
  const seen = useRef("");
  useEffect(() => {
    if (!view || !live.cursor || editor || review || confirm || busy || loading) return;
    const token = [live.cursor, live.shared, live.running].join("/");
    if (seen.current === token) return;
    seen.current = token;
    if (live.cursor === view.cursor && live.shared === view.shared && live.running === view.running)
      return;
    const selected =
      page === "runs" && live.items.some((t) => t.id === view.selected) ? view.selected : "";
    void request("list", selected);
  }, [live, view, page, busy, loading, editor, review, confirm, request]);
  function edit(seed: EditorSeed) {
    sequence.current++;
    setConfirm(undefined);
    fail("");
    setEditor(seed);
  }
  function select(next: TaskPage, id = "") {
    setConfirm(undefined);
    setFilter(id);
    setPage(next);
    fail("");
    if (!view) {
      void request("list");
      return;
    }
    sequence.current++;
    setView((v) => v && { ...v, selected: "", goal: "", answer: "" });
  }
  async function save(data: Partial<TaskRequest> & { action: string }) {
    const result = await request(data.action, data.id, data);
    if (!result) return;
    if (app.taskDraft) app.taskSaved();
    setEditor(undefined);
    setFilter("");
    setPage(
      data.action === "routine-save"
        ? "routines"
        : data.action === "template-save"
          ? "templates"
          : "runs",
    );
  }
  async function perform(action: string, id = "", version = "") {
    const result =
      action === "read-all"
        ? await request(action, "", {
            readThrough: Math.max(0, ...(view?.items ?? []).map((item) => item.finished ?? 0)),
          })
        : await request(action, id, { version });
    if (result && (action === "read" || action === "routine-run")) {
      setFilter("");
      setPage("runs");
    }
    return result;
  }
  async function reveal(id: string) {
    if (lock.current) return;
    lock.current = true;
    const serial = ++sequence.current;
    setBusy(true);
    try {
      await Desktop.revealTaskWorktree(s.revision, id);
      if (sequence.current === serial) fail("");
    } catch (e) {
      if (sequence.current === serial) fail(t.errors[errorKey(e)]);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  if (review) {
    return <ProjectChanges app={app} taskId={review} close={() => setReview("")} />;
  }
  const canCreate = !!s.project && !!s.profiles.length;
  const disabled = busy || !view;
  const library = view && {
    app,
    view,
    busy,
    perform,
    edit,
    canCreate: canCreate && !view.paused,
    history: (id: string) => select("runs", id),
  };
  const title = editor
    ? editor.template
      ? p.templates
      : editor.schedule
        ? p.routines
        : t.newTask
    : t.activity;
  return (
    <Dialog wide title={title} locked={busy} closeLabel={t.close} close={close}>
      {!editor && (
        <>
          <TaskTabs
            app={app}
            page={page}
            select={select}
            busy={busy}
            unread={view?.items.filter((item) => item.unread).length ?? 0}
          />
          <div className="work-bar task-commands">
            <span className="task-service">
              {view?.paused ? <CirclePause /> : <CircleCheck />}
              {view?.paused ? t.taskPaused : view?.running ? t.taskRunning : t.taskIdle}
              {view?.shared && (
                <span data-test="shared-core" title={t.taskCoreHint}>
                  · {t.taskCore}
                </span>
              )}
            </span>
            <div className="space" />
            <button
              className="icon"
              disabled={busy || (!view && !error)}
              aria-label={t.refresh}
              title={t.refresh}
              onClick={() => void request("list")}
            >
              <RefreshCw className={!view && !error ? "spin" : undefined} />
            </button>
            <button
              className="secondary"
              disabled={disabled}
              onClick={() => {
                if (view?.paused) void request("start");
                else {
                  sequence.current++;
                  setConfirm({ action: "pause", id: "" });
                }
              }}
            >
              {view?.paused ? t.taskStart : t.taskStop}
            </button>
            {page === "templates" ? (
              <button
                className="primary"
                data-test="new-template"
                disabled={disabled}
                onClick={() => edit({ template: "new", title: "", goal: "" })}
              >
                <Plus />
                {p.newTemplate}
              </button>
            ) : (
              page !== "notifications" && (
                <button
                  className="primary"
                  data-test="new-task"
                  disabled={disabled || !canCreate || view?.paused}
                  onClick={() =>
                    edit({
                      title: "",
                      goal: "",
                      schedule: page === "routines" ? ruleFor("daily") : undefined,
                    })
                  }
                >
                  <Plus />
                  {page === "routines" ? p.newRoutine : t.newTask}
                </button>
              )
            )}
          </div>
        </>
      )}
      {confirm && (
        <div className="work-bar task-question">
          <span>{confirm.action === "pause" ? t.taskStopConfirm : t.taskDeleteConfirm}</span>
          <div className="space" />
          <button className="secondary" disabled={busy} onClick={() => setConfirm(undefined)}>
            {t.cancel}
          </button>
          <button
            className="danger"
            data-test="confirm-task"
            disabled={busy}
            onClick={() => void request(confirm.action, confirm.id)}
          >
            {confirm.action === "pause" ? t.taskStop : t.taskRemove}
          </button>
        </div>
      )}
      {error && (
        <div className="error task-error" role="alert">
          {error}
        </div>
      )}
      {editor ? (
        <TaskEditor
          app={app}
          seed={editor}
          chat={!!app.taskDraft}
          busy={busy}
          submit={(data) => void save(data)}
          cancel={() => {
            if (app.taskDraft) close();
            else {
              setEditor(undefined);
              fail("");
            }
          }}
        />
      ) : !view ? (
        <div
          className="workspace-view task-view"
          role="status"
          aria-busy="true"
          aria-label={t.working}
        >
          <div className="file-list">
            {[0, 1, 2].map((i) => (
              <div key={i} className="skeleton-stack" style={{ padding: "8px 10px", gap: 6 }}>
                <span
                  className="skeleton"
                  style={{ width: i % 2 === 0 ? "70%" : "58%", height: 13 }}
                />
                <span className="skeleton" style={{ width: "46%", height: 11 }} />
              </div>
            ))}
          </div>
          <div className="compare skeleton-stack">
            <span className="skeleton" style={{ width: "38%", height: 16 }} />
            <span className="skeleton" style={{ width: "62%", height: 12 }} />
            <span className="skeleton" style={{ width: "88%", height: 12 }} />
            <span className="skeleton" style={{ width: "74%", height: 12 }} />
          </div>
        </div>
      ) : page === "routines" && library ? (
        <Routines {...library} />
      ) : page === "templates" && library ? (
        <Templates {...library} />
      ) : page === "notifications" && library ? (
        <Notifications {...library} />
      ) : (
        <>
          {filter && (
            <div className="task-filter">
              <button className="secondary" onClick={() => select("runs")}>
                {p.allRuns}
              </button>
              {view.routines.find((v) => v.id === filter)?.title}
            </div>
          )}
          {!items.length ? (
            <div className="empty-work">
              <div className="task-empty">
                <CalendarClock />
                <h3>{filter ? p.noRuns : t.taskEmpty}</h3>
                <p>{canCreate ? t.taskDetails : t.taskSetup}</p>
                {!filter && (
                  <div className="task-actions">
                    {taskExamples(p)
                      .filter((v) => !v.schedule)
                      .slice(0, 2)
                      .map((seed) => (
                        <button
                          key={seed.title}
                          className="secondary"
                          disabled={!canCreate || busy}
                          onClick={() => edit(seed)}
                        >
                          {seed.title}
                        </button>
                      ))}
                    <button className="secondary" onClick={() => select("routines")}>
                      {p.fromText}
                    </button>
                    <button className="secondary" onClick={() => select("templates")}>
                      {p.templates}
                    </button>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="workspace-view task-view">
              <div className="file-list">
                {items.map((item) => (
                  <button
                    data-test="task-item"
                    title={item.title}
                    key={item.id}
                    disabled={busy}
                    aria-pressed={item.id === selection?.id}
                    onClick={() => {
                      setRetryProvider("");
                      void request(item.unread ? "read" : "list", item.id);
                    }}
                  >
                    <span>
                      {item.unread && <i className="task-dot" data-unread="true" />}
                      {item.title}
                    </span>
                    <small data-state={item.status}>
                      {label(item.status)} · {time(item.start || item.created)}
                      {item.worktree ? ` · ${t.taskWorktreeCreated}` : ""}
                    </small>
                  </button>
                ))}
              </div>
              {!selection ? (
                <div className="empty-work">{t.taskPick}</div>
              ) : (
                <div className="compare">
                  <div className="modal-body stack task-detail" key={selection.id}>
                    <h3>{selection.title}</h3>
                    <p>
                      {selection.project} · {selection.model} ·{" "}
                      <strong data-test="task-status" data-state={selection.status}>
                        {label(selection.status)}
                      </strong>
                    </p>
                    {selection.runAfterQuit && <p data-test="run-after-quit">{t.taskAfterQuit}</p>}
                    {selection.start > 0 && (
                      <p>
                        {t.taskDue} · {time(selection.start)}
                      </p>
                    )}
                    <h4>{t.taskGoal}</h4>
                    <div className="plain">{view.goal}</div>
                    <div className="task-actions">
                      <button
                        className="secondary"
                        data-test="copy-template"
                        disabled={busy}
                        onClick={() =>
                          edit({ template: "new", title: selection.title, goal: view.goal })
                        }
                      >
                        {p.copyTemplate}
                      </button>
                    </div>
                    {selection.worktree && (
                      <div className="task-worktree-card">
                        <strong>{t.taskWorktreeCreated}</strong>
                        <span>
                          {t.taskBranch}: {selection.worktree.branch}
                        </span>
                        <code>
                          {t.taskBase} · {selection.worktree.base.slice(0, 12)}
                        </code>
                        {!active(selection.status) && selection.worktree.attached && (
                          <>
                            <p>{t.taskReviewHint}</p>
                            <div className="task-copy-actions">
                              <button
                                className="primary"
                                data-test="review-task"
                                disabled={busy}
                                onClick={() => {
                                  sequence.current++;
                                  setConfirm(undefined);
                                  setReview(selection.id);
                                }}
                              >
                                <FileDiff />
                                {t.taskReview}
                              </button>
                              <button
                                className="secondary"
                                data-test="reveal-task"
                                disabled={busy}
                                onClick={() => void reveal(selection.id)}
                              >
                                <FolderOpen />
                                {t.taskReveal}
                              </button>
                            </div>
                          </>
                        )}
                        {selection.status === "done" && !selection.worktree.attached && (
                          <p>{t.taskRemovedCopy}</p>
                        )}
                      </div>
                    )}
                    {selection.error &&
                      !(view.needsProvider && selection.error === "KIPIVO_CONFIG") && (
                        <div className="error">{t.errors[errorKey(selection.error)]}</div>
                      )}
                    {view.needsProvider && (
                      <div className="stack">
                        <p role="status">
                          {s.profiles.length ? t.taskReplaceModel : t.taskAddModel}
                        </p>
                        {!!s.profiles.length && (
                          <label>
                            {t.model}
                            <select
                              data-test="retry-provider"
                              value={replacement}
                              disabled={busy}
                              onChange={(event) => setRetryProvider(event.target.value)}
                            >
                              <option value="" disabled>
                                {t.taskChooseModel}
                              </option>
                              {s.profiles.map((profile) => (
                                <option key={profile.id} value={profile.id}>
                                  {profile.name} · {profile.model}
                                </option>
                              ))}
                            </select>
                          </label>
                        )}
                      </div>
                    )}
                    {view.answerUnavailable && (
                      <p role="status" data-test="task-answer-unavailable">
                        {t.taskAnswerUnavailable}
                      </p>
                    )}
                    {view.answer && (
                      <>
                        <h4>{t.taskResult}</h4>
                        <Answer text={view.answer} t={t} />
                      </>
                    )}
                  </div>
                  <div className="work-bar">
                    {active(selection.status) ? (
                      <button
                        className="secondary"
                        disabled={
                          busy ||
                          selection.status === "canceling" ||
                          selection.status === "interrupting"
                        }
                        onClick={() => void request("cancel", selection.id)}
                      >
                        <Square />
                        {t.taskCancel}
                      </button>
                    ) : (
                      <>
                        {selection.worktree?.attached ? (
                          <button
                            className="secondary"
                            data-test="remove-worktree"
                            disabled={busy}
                            onClick={() => void request("remove-worktree", selection.id)}
                          >
                            {t.taskRemoveWorktree}
                          </button>
                        ) : (
                          <button
                            className="secondary"
                            data-test="delete-task"
                            disabled={busy}
                            onClick={() => {
                              sequence.current++;
                              setConfirm({ action: "delete", id: selection.id });
                            }}
                          >
                            <Trash2 />
                            {t.taskRemove}
                          </button>
                        )}
                        <button
                          className="secondary"
                          data-test="retry-task"
                          disabled={busy || view.paused || (view.needsProvider && !replacement)}
                          onClick={() =>
                            void request("retry", selection.id, { provider: replacement })
                          }
                        >
                          <RotateCw />
                          {t.taskAgain}
                        </button>
                      </>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </Dialog>
  );
}
