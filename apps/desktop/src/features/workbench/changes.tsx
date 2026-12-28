import {
  ArrowLeft,
  Check,
  FileDiff,
  FilePenLine,
  GitBranch,
  RefreshCw,
  Undo2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { Workspace } from "../../app/controller.js";
import {
  Desktop,
  type Comparison,
  type Change,
  type Exchange,
  type Changes,
  type GitCommit,
  type GitCommitDetail,
  type PatchRequest,
} from "../../bindings.gen.js";
import { Dialog } from "../../components/dialog.js";
import { errorKey, type Labels } from "../../i18n/index.js";
import { CommentShelf, DiffLines } from "./diff-comments.js";
import { diffCoordinates } from "./file-format.js";

export function changeKind(change: Pick<Change, "index" | "work" | "ignoredOutput">) {
  if (change.ignoredOutput) return "ignored" as const;
  const status = change.index + change.work;
  if (status.includes("D")) return "deleted" as const;
  if (status.includes("?")) return "added" as const;
  return "modified" as const;
}

function writeKindLabel(kind: string, t: Labels) {
  if (kind === "created") return t.changeAdded;
  if (kind === "deleted") return t.changeDeleted;
  return t.changeModified;
}

export type SplitDiffRow = {
  kind: "hunk" | "pair";
  hunk?: string;
  leftNo?: number;
  leftText?: string;
  leftMarker?: string;
  leftKind?: "context" | "removed" | "empty";
  rightNo?: number;
  rightText?: string;
  rightMarker?: string;
  rightKind?: "context" | "added" | "empty";
};

export function parseSplitDiff(diff: string): SplitDiffRow[] {
  const rows: SplitDiffRow[] = [];
  const lines = diffCoordinates(diff);
  type Edit = { no: number; text: string; marker?: string };
  const removed: Edit[] = [];
  const added: Edit[] = [];
  function flush() {
    for (let i = 0; i < Math.max(removed.length, added.length); i++) {
      const left = removed[i];
      const right = added[i];
      rows.push({
        kind: "pair",
        leftNo: left?.no,
        leftText: left?.text ?? "",
        leftMarker: left?.marker,
        leftKind: left ? "removed" : "empty",
        rightNo: right?.no,
        rightText: right?.text ?? "",
        rightMarker: right?.marker,
        rightKind: right ? "added" : "empty",
      });
    }
    removed.length = added.length = 0;
  }
  for (const [i, line] of lines.entries()) {
    if (line.style === "region") {
      flush();
      rows.push({ kind: "hunk", hunk: line.text });
      continue;
    }
    if (line.line === undefined) continue;
    const text = line.text.slice(1);
    const next = lines[i + 1]?.text;
    const marker = next?.startsWith("\\ ") ? next : undefined;
    if (line.beforeLine === undefined) {
      const edits = line.side === "before" ? removed : added;
      edits.push({ no: line.line, text, marker });
    } else {
      flush();
      rows.push({
        kind: "pair",
        leftNo: line.beforeLine,
        leftText: text,
        leftMarker: marker,
        leftKind: "context",
        rightNo: line.line,
        rightText: text,
        rightMarker: marker,
        rightKind: "context",
      });
    }
  }
  flush();
  return rows;
}

export function Compare({
  value,
  t,
  app,
  taskId,
}: {
  value: Comparison;
  t: Labels;
  app?: Workspace;
  taskId?: string;
}) {
  const [mode, set] = useState<"diff" | "split" | "before" | "after">("diff");
  const splitRows = useMemo(
    () => (mode === "split" && value.diff ? parseSplitDiff(value.diff) : []),
    [mode, value.diff],
  );
  return (
    <div className="compare">
      <div className="compare-head">
        <strong title={value.path}>{value.path}</strong>
        <div className="segmented">
          {(
            [
              ["diff", t.diffView],
              ["split", t.splitView],
              ["before", t.before],
              ["after", t.after],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              data-test={`compare-${key}`}
              aria-pressed={mode === key}
              onClick={() => set(key)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      {mode === "split" ? (
        <div className="diff-content split-diff" tabIndex={0}>
          {splitRows.length ? (
            splitRows.map((row, idx) =>
              row.kind === "hunk" ? (
                <div className="split-hunk" key={idx}>
                  {row.hunk}
                </div>
              ) : (
                <div className="split-row" key={idx}>
                  <span className={`split-cell ${row.leftKind ?? "empty"}`}>
                    <small>{row.leftNo ?? ""}</small>
                    <code>{row.leftText}</code>
                    {row.leftMarker && <em>{row.leftMarker}</em>}
                  </span>
                  <span className={`split-cell ${row.rightKind ?? "empty"}`}>
                    <small>{row.rightNo ?? ""}</small>
                    <code>{row.rightText}</code>
                    {row.rightMarker && <em>{row.rightMarker}</em>}
                  </span>
                </div>
              ),
            )
          ) : (
            <div className="split-empty">{t.noTextChange}</div>
          )}
        </div>
      ) : (
        <pre tabIndex={0} className="diff-content">
          {mode === "diff" ? (
            value.diff ? (
              app ? (
                <DiffLines app={app} view={value} taskId={taskId} />
              ) : (
                diffCoordinates(value.diff).map((row, i) => (
                  <span key={i} className={row.style}>
                    {row.text}
                    {"\n"}
                  </span>
                ))
              )
            ) : (
              t.noTextChange
            )
          ) : (
            value[mode]
          )}
        </pre>
      )}
    </div>
  );
}

export function ProjectChanges({
  app,
  close,
  taskId,
}: {
  app: Workspace;
  close: () => void;
  taskId?: string;
}) {
  const { state, t, locale } = app;
  const [list, update] = useState<Changes>();
  const [refresh, reload] = useState(0);
  const [selected, select] = useState(app.diffTarget?.path ?? "");
  const [file, show] = useState<Comparison>();
  const [error, fail] = useState("");
  const [unavailable, setUnavailable] = useState(false);
  const [problem, report] = useState("");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [history, setHistory] = useState<GitCommit[]>();
  const [historyError, setHistoryError] = useState("");
  const [selectedCommit, setSelectedCommit] = useState("");
  const [commitDetail, setCommitDetail] = useState<GitCommitDetail>();
  const [commitError, setCommitError] = useState("");
  const [undoing, setUndoing] = useState(false);
  const [undoError, setUndoError] = useState("");
  useEffect(() => {
    let active = true;
    update(undefined);
    fail("");
    setUnavailable(false);
    show(undefined);
    setHistoryOpen(false);
    setHistory(undefined);
    setHistoryError("");
    setSelectedCommit("");
    setCommitDetail(undefined);
    setCommitError("");
    setUndoError("");
    const listing = taskId
      ? Desktop.taskChanges(state.revision, taskId)
      : Desktop.changes(state.revision);
    void listing.then(
      (result) => {
        if (!active) return;
        update(result);
        select((old) =>
          result.files.some((f) => f.path === old) ? old : (result.files[0]?.path ?? ""),
        );
      },
      (e) => {
        if (!active) return;
        if (!taskId && errorKey(e) === "GIT_UNAVAILABLE") setUnavailable(true);
        else fail(t.errors[errorKey(e)]);
      },
    );
    return () => {
      active = false;
    };
  }, [state.revision, refresh, t, taskId]);
  const recentWrite = taskId ? undefined : (list?.writes ?? state.lastWrite);
  const undo = () => {
    if (!recentWrite || recentWrite.undone || undoing) return;
    setUndoing(true);
    setUndoError("");
    void app
      .action(
        (s) => Desktop.undoWrites(s.revision, recentWrite.id),
        undefined,
        (key) => setUndoError(t.errors[key]),
      )
      .then((ok) => {
        if (ok) reload((n) => n + 1);
        setUndoing(false);
      });
  };
  useEffect(() => {
    if (!historyOpen || history) return;
    let active = true;
    setHistoryError("");
    void Desktop.gitLog(state.revision).then(
      (commits) => {
        if (active) setHistory(commits);
      },
      (e) => {
        if (active) setHistoryError(t.errors[errorKey(e)]);
      },
    );
    return () => {
      active = false;
    };
  }, [history, historyOpen, state.revision, t]);
  useEffect(() => {
    if (!historyOpen || !selectedCommit) return;
    let active = true;
    setCommitDetail(undefined);
    setCommitError("");
    void Desktop.gitCommit(state.revision, selectedCommit).then(
      (detail) => {
        if (active) setCommitDetail(detail);
      },
      (e) => {
        if (active) setCommitError(t.errors[errorKey(e)]);
      },
    );
    return () => {
      active = false;
    };
  }, [historyOpen, selectedCommit, state.revision, t]);
  useEffect(() => {
    let active = true;
    show(undefined);
    report("");
    if (list && selected) {
      const preview = taskId
        ? Desktop.taskInspect(state.revision, taskId, selected)
        : Desktop.inspect(state.revision, selected);
      void preview.then(
        (v) => {
          if (active) show(v);
        },
        (e) => {
          if (active) report(t.errors[errorKey(e)]);
        },
      );
    }
    return () => {
      active = false;
    };
  }, [state.revision, list, selected, t, taskId]);
  return (
    <Dialog
      title={taskId ? t.taskReview : t.changes}
      close={close}
      closeLabel={taskId ? t.taskBack : t.close}
      wide
    >
      <div className="work-bar">
        {taskId && (
          <button className="secondary" onClick={close} data-test="back-to-task">
            <ArrowLeft />
            {t.taskBack}
          </button>
        )}
        <div className="work-bar-meta">
          {list?.summary ? (
            <div className="git-summary" data-test="git-summary">
              <span className="git-pill">
                <GitBranch size={12} />
                <strong>
                  {list.summary.detached ? t.detachedHead : list.summary.branch || t.headRev}
                </strong>
              </span>
              {list.summary.head ? (
                <code className="git-pill">{list.summary.head.slice(0, 7)}</code>
              ) : list.summary.unborn ? (
                <span className="git-pill">{t.unbornHead}</span>
              ) : null}
              {list.summary.worktree && <span className="git-pill">{t.linkedWorktree}</span>}
              {!!(list.summary.ahead || list.summary.behind) && (
                <code className="git-pill">
                  {list.summary.ahead ? `↑${list.summary.ahead}` : ""}
                  {list.summary.ahead && list.summary.behind ? " " : ""}
                  {list.summary.behind ? `↓${list.summary.behind}` : ""}
                </code>
              )}
            </div>
          ) : (
            <span>{t.changedHelp}</span>
          )}
        </div>
        <button
          className="secondary"
          disabled={!list && !error && !unavailable}
          onClick={() => reload((n) => n + 1)}
        >
          <RefreshCw className={!list && !error && !unavailable ? "spin" : undefined} />
          {t.refresh}
        </button>
        {!taskId && (
          <button
            className="secondary"
            disabled={!list || !!error || unavailable}
            aria-pressed={historyOpen}
            data-test="git-history"
            onClick={() => setHistoryOpen((open) => !open)}
          >
            <GitBranch />
            {historyOpen ? t.hideGitHistory : t.gitHistory}
          </button>
        )}
      </div>
      {recentWrite && (
        <section
          className="write-summary"
          aria-label={recentWrite.manual ? t.files.lastSave : t.autoWrites}
        >
          <div className="write-summary-head">
            <div>
              <strong>{recentWrite.manual ? t.files.lastSave : t.autoWrites}</strong>
              <span>{recentWrite.manual ? t.files.undoHint : t.autoWritesHint}</span>
            </div>
            <button
              className="secondary"
              disabled={recentWrite.undone || undoing}
              onClick={undo}
              data-test="undo-writes"
            >
              <Undo2 />
              {recentWrite.undone ? t.undone : undoing ? t.undoing : t.undoWrites}
            </button>
          </div>
          <ul>
            {recentWrite.files.map((item) => (
              <li key={item.path}>
                <code>{writeKindLabel(item.kind, t)}</code>
                <span>{item.path}</span>
                {(item.added || item.removed) && (
                  <small>
                    +{item.added ?? 0} −{item.removed ?? 0}
                  </small>
                )}
              </li>
            ))}
          </ul>
          {undoError && <p role="alert">{undoError}</p>}
        </section>
      )}
      <CommentShelf app={app} />
      {app.diffTarget &&
        list &&
        (app.diffTarget.path !== selected || (file && file.stamp !== app.diffTarget.version)) && (
          <p className="file-warning">{t.errors.REFERENCE_CHANGED}</p>
        )}
      {historyOpen ? (
        <div className="git-history" role="region" aria-label={t.gitHistory} aria-busy={!history}>
          {historyError ? (
            <div className="empty-work" role="alert">
              {historyError}
            </div>
          ) : !history ? (
            <div className="empty-work">{t.gitHistoryLoading}</div>
          ) : history.length === 0 ? (
            <div className="empty-work">{t.gitHistoryEmpty}</div>
          ) : (
            <>
              <ol>
                {history.map((commit) => (
                  <li key={commit.id}>
                    <button
                      className="git-commit-row"
                      aria-pressed={selectedCommit === commit.id}
                      onClick={() => setSelectedCommit(commit.id)}
                    >
                      <code>{commit.id}</code>
                      <span>
                        <strong>{commit.subject || t.untitledCommit}</strong>
                        <small>
                          {commit.author} · {new Date(commit.time * 1000).toLocaleString(locale)}
                        </small>
                      </span>
                    </button>
                  </li>
                ))}
              </ol>
              {selectedCommit && (
                <section className="git-commit-detail" aria-live="polite">
                  {commitError ? (
                    <div className="empty-work" role="alert">
                      {commitError}
                    </div>
                  ) : !commitDetail ? (
                    <div className="empty-work" role="status" aria-busy="true">
                      {t.gitCommitLoading}
                    </div>
                  ) : (
                    <>
                      <div className="git-commit-detail-head">
                        <strong>{commitDetail.commit.subject || t.untitledCommit}</strong>
                        <small>
                          {commitDetail.commit.author} ·{" "}
                          {new Date(commitDetail.commit.time * 1000).toLocaleString(locale)}
                        </small>
                      </div>
                      <ul>
                        {commitDetail.files.map((file) => (
                          <li key={`${file.status}-${file.path}`}>
                            <code className={`git-file-status git-file-${file.status}`}>
                              {file.status}
                            </code>
                            <span>{file.path}</span>
                          </li>
                        ))}
                      </ul>
                      {commitDetail.more && <p>{t.gitCommitMore}</p>}
                      {!commitDetail.files.length && <p>{t.gitCommitNoFiles}</p>}
                    </>
                  )}
                </section>
              )}
            </>
          )}
        </div>
      ) : error ? (
        <div className="empty-work" role="alert">
          {error}
        </div>
      ) : unavailable ? (
        <div className="empty-work git-unavailable">
          <strong>{t.gitUnavailable}</strong>
          <p>{t.gitUnavailableHint}</p>
          <button
            className="secondary"
            onClick={() => {
              close();
              app.projectPanel.files();
            }}
          >
            {t.files.title}
          </button>
        </div>
      ) : !list ? (
        <div className="workspace-view" role="status" aria-busy="true" aria-label={t.working}>
          <div className="file-list">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="skeleton-row">
                <span className="skeleton" style={{ width: 15, height: 15, flexShrink: 0 }} />
                <span
                  className="skeleton"
                  style={{ width: i % 2 === 0 ? "72%" : "56%", height: 13 }}
                />
              </div>
            ))}
          </div>
          <div className="compare skeleton-stack">
            <span className="skeleton" style={{ width: "42%", height: 15 }} />
            <span className="skeleton" style={{ width: "92%", height: 12 }} />
            <span className="skeleton" style={{ width: "84%", height: 12 }} />
            <span className="skeleton" style={{ width: "68%", height: 12 }} />
            <span className="skeleton" style={{ width: "78%", height: 12 }} />
          </div>
        </div>
      ) : !list.files.length ? (
        <div className="empty-work">{t.noChanges}</div>
      ) : (
        <div className="workspace-view">
          <div className="file-list">
            {list.files.map((f) => {
              const kind = changeKind(f);
              const label = {
                ignored: t.taskIgnored,
                added: t.changeAdded,
                deleted: t.changeDeleted,
                modified: t.changeModified,
              }[kind];
              const location = f.ignoredOutput
                ? t.taskIgnoredHint
                : [f.index !== " " && t.staged, f.work !== " " && t.unstaged]
                    .filter(Boolean)
                    .join(" · ");
              return (
                <button
                  key={f.path}
                  aria-pressed={selected === f.path}
                  title={[f.path, label, location].filter(Boolean).join(" · ")}
                  onClick={() => select(f.path)}
                >
                  <FileDiff />
                  <span>{f.path}</span>
                  <span className="change-label" aria-label={label}>
                    {label}
                  </span>
                </button>
              );
            })}
            {list.more && <p>{t.moreChanges}</p>}
          </div>
          {file ? (
            <Compare
              value={file}
              t={t}
              app={!taskId || list.currentProject ? app : undefined}
              taskId={taskId}
            />
          ) : problem ? (
            <div className="empty-work" role="alert">
              {problem}
            </div>
          ) : (
            <div
              className="compare skeleton-stack"
              role="status"
              aria-busy="true"
              aria-label={t.working}
            >
              <span className="skeleton" style={{ width: "46%", height: 15 }} />
              <span className="skeleton" style={{ width: "90%", height: 12 }} />
              <span className="skeleton" style={{ width: "80%", height: 12 }} />
              <span className="skeleton" style={{ width: "66%", height: 12 }} />
            </div>
          )}
        </div>
      )}
    </Dialog>
  );
}

function Review({
  app,
  message,
  proposal,
  close,
}: {
  app: Workspace;
  message: number;
  proposal: number;
  close: () => void;
}) {
  const { state, t } = app;
  const [result, setResult] = useState<Comparison>();
  const [text, edit] = useState("");
  const [editing, toggle] = useState(false);
  const [failure, fail] = useState("");
  const [waiting, wait] = useState(false);
  const [submitted, preview] = useState({ text: "" });
  const req: PatchRequest = {
    message,
    proposal,
    text,
    stamp: result?.stamp ?? "",
    locale: app.locale,
    reject: false,
  };
  useEffect(() => {
    let active = true;
    wait(true);
    fail("");
    void Desktop.preview(state.revision, {
      message,
      proposal,
      text: submitted.text,
      stamp: "",
      locale: app.locale,
      reject: false,
    })
      .then(
        (v) => {
          if (active) {
            setResult(v);
            edit(v.patch);
            toggle(false);
          }
        },
        (e) => {
          if (active) fail(t.errors[errorKey(e)]);
        },
      )
      .finally(() => {
        if (active) wait(false);
      });
    return () => {
      active = false;
    };
  }, [message, proposal, state.revision, submitted, app.locale, t]);
  const decide = (reject: boolean) =>
    app.action(
      (s) => Desktop.decide(s.revision, { ...req, reject }),
      (s) => {
        if (s.messages[message]?.proposals?.[proposal]?.status !== "pending") close();
      },
    );
  const pending = waiting || app.busy;
  return (
    <Dialog title={t.reviewEdit} closeLabel={t.close} close={close} locked={pending} wide>
      <div className="review-wrap">
        {editing ? (
          <textarea
            spellCheck={false}
            className="edit-patch"
            aria-label={t.editPatch}
            value={text}
            onChange={(e) => edit(e.target.value)}
            maxLength={131072}
          />
        ) : result ? (
          <Compare value={result} t={t} />
        ) : (
          <div className="empty-work">{pending ? t.working : t.noPreview}</div>
        )}
        {(failure || app.failure) && (
          <p className="error" role="alert">
            {failure || app.failure}
          </p>
        )}
        <div className="buttons">
          <button
            className="muted danger-text push"
            disabled={pending}
            onClick={() => void decide(true)}
          >
            {t.reject}
          </button>
          {editing || failure ? (
            <button
              className="primary"
              disabled={pending || (!text.trim() && editing)}
              onClick={() => preview({ text })}
            >
              <RefreshCw />
              {t.previewEdit}
            </button>
          ) : (
            <>
              <button
                className="secondary"
                disabled={pending || !result}
                onClick={() => toggle(true)}
              >
                <FilePenLine />
                {t.editPatch}
              </button>
              <button
                className="primary"
                disabled={pending || !result || result.patch !== text}
                onClick={() => void decide(false)}
              >
                {t.applyEdit}
              </button>
            </>
          )}
        </div>
      </div>
    </Dialog>
  );
}

export function Proposals({ app, entry }: { app: Workspace; entry: Exchange }) {
  const { t } = app;
  const [review, open] = useState<number>();
  if (!entry.proposals?.length) return null;
  return (
    <>
      {entry.proposals.map((p, i) => {
        const pending = p.status === "pending";
        const Icon = pending ? FileDiff : p.status === "applied" ? Check : X;
        return (
          <button
            key={i}
            className="proposal"
            data-test="proposal"
            disabled={!pending || app.busy}
            onClick={() => {
              app.fail(undefined);
              open(i);
            }}
          >
            <Icon />
            <span>{p.path}</span>
            <b>{pending ? t.reviewEdit : p.status === "applied" ? t.applied : t.rejected}</b>
          </button>
        );
      })}
      {review !== undefined && (
        <Review
          app={app}
          message={app.state.messages.indexOf(entry)}
          proposal={review}
          close={() => {
            app.fail(undefined);
            open(undefined);
          }}
        />
      )}
    </>
  );
}
