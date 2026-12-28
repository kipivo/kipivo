import {
  CalendarClock,
  FileText,
  GitBranch,
  MessageSquare,
  NotebookPen,
  Settings2,
} from "lucide-react";
import { useState, useEffect, type KeyboardEvent } from "react";
import type { Workspace } from "../../app/controller.js";
import { settingResults } from "../../app/setting-search.js";
import { Desktop, type ChatHit } from "../../bindings.gen.js";
import { useFilePage } from "./use-file-page.js";

type Result = {
  key: string;
  group: string;
  Icon: typeof FileText;
  title: string;
  detail?: string;
  open: () => void;
};
export function useWorkspaceSearch(app: Workspace) {
  const { state: s, projectPanel, t } = app;
  const term = app.query.trim();
  const key = JSON.stringify([term, s.revision]);
  const [matches, setMatches] = useState<{ key: string; hits: ChatHit[] }>();
  const [cursor, setCursor] = useState<{ key: string; id: string }>();
  const names = useFilePage(
    s.revision,
    s.project && term ? { mode: "name", query: term } : undefined,
  );
  const body = useFilePage(
    s.revision,
    s.project && term ? { mode: "content", query: term, respectIgnore: true } : undefined,
  );
  useEffect(() => {
    if (!term) return;
    let current = true;
    const timer = setTimeout(() => {
      void Desktop.searchChats(s.revision, term).then(
        (hits) => {
          if (current) setMatches({ key, hits });
        },
        () => {
          if (current) setMatches({ key, hits: [] });
        },
      );
    }, 100);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [key, s.revision, term]);
  const results: Result[] = [];
  if (term) {
    const includes = (text: string) => text.toLocaleLowerCase().includes(term.toLocaleLowerCase());
    const hits = matches?.key === key ? matches.hits : [];
    for (const chat of s.chats) {
      const hit = hits.find((h) => h.id === chat.id);
      if (!hit && !includes(chat.title || t.newChat)) continue;
      results.push({
        key: "chat" + chat.id,
        group: t.files.chats,
        Icon: MessageSquare,
        title: chat.title || t.newChat,
        detail: hit?.excerpt,
        open: () => void app.chat("open", chat.id, "", hit?.message),
      });
    }
    for (const [id, draft] of app.drafts.detached) {
      if (includes(draft.text))
        results.push({
          key: "draft" + id,
          group: t.files.chats,
          Icon: NotebookPen,
          title: draft.text || t.files.unsent,
          detail: t.files.unsent,
          open: () => void app.resumeDraft(id),
        });
    }
    for (const setting of settingResults(t, term)) {
      results.push({
        key: "settings" + setting.panel + setting.target,
        group: t.settings,
        Icon: Settings2,
        title: setting.label,
        open: () => app.openPanel(setting.panel, setting.target),
      });
    }
    for (const item of projectPanel.index.items) {
      if (!includes([item.title, item.model, item.project, item.worktree?.branch].join(" ")))
        continue;
      results.push({
        key: "task" + item.id,
        group: t.activity,
        Icon: item.worktree ? GitBranch : CalendarClock,
        title: item.title,
        detail:
          item.project + " · " + (t.taskState[item.status as keyof typeof t.taskState] ?? t.failed),
        open: () => app.openTask(item.id),
      });
    }
    for (const entry of [...(names.page?.entries ?? []), ...(body.page?.entries ?? [])]) {
      results.push({
        key: "file" + entry.path + ":" + (entry.line ?? 0),
        group: entry.line ? t.files.byBody : t.files.title,
        Icon: FileText,
        title: entry.path + (entry.line ? ":" + entry.line : ""),
        detail: entry.excerpt,
        open: () =>
          projectPanel.files({
            path: entry.path,
            version: entry.version,
            start: entry.line,
            end: entry.line,
            query: entry.line ? term : undefined,
          }),
      });
    }
  }
  const selected = Math.max(
    0,
    results.findIndex((r) => cursor?.key === key && r.key === cursor.id),
  );
  function open(row: Result) {
    if (app.busy) return;
    app.setQuery("");
    app.search.current?.blur();
    row.open();
  }
  function navigate(e: KeyboardEvent<HTMLInputElement>) {
    if (!term || !results.length || e.nativeEvent.isComposing) return;
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      const next = (selected + (e.key === "ArrowUp" ? -1 : 1) + results.length) % results.length;
      setCursor({ key, id: results[next]!.key });
    } else if (e.key === "Enter") {
      e.preventDefault();
      open(results[selected]!);
    }
  }
  const active = results[selected] ? "global-hit-" + selected : undefined;
  useEffect(() => {
    if (active) document.getElementById(active)?.scrollIntoView({ block: "nearest" });
  }, [active, cursor]);
  const loading = names.loading || body.loading || matches?.key !== key;
  const view = (
    <div
      className="chats search-results"
      id="global-results"
      role="listbox"
      aria-label={t.files.everywhere}
    >
      {results.map((row, i) => (
        <div key={row.key}>
          {row.group !== results[i - 1]?.group && (
            <div className="section-heading">{row.group}</div>
          )}
          <button
            className="global-hit"
            id={"global-hit-" + i}
            role="option"
            aria-selected={selected === i}
            title={row.title}
            disabled={app.busy}
            onClick={() => open(row)}
          >
            <row.Icon />
            <span>
              <strong>{row.title}</strong>
              {row.detail && <small>{row.detail}</small>}
            </span>
          </button>
        </div>
      ))}
      {loading ? (
        <p className="no-result" role="status">
          {t.working}
        </p>
      ) : (
        !results.length && <p className="no-result">{t.files.noMatches}</p>
      )}
      {(names.page?.limited || body.page?.limited) && (
        <p className="no-result">{t.files.limited}</p>
      )}
      {s.project && !loading && <p className="no-result">{t.files.searchScope}</p>}
      {(body.error || names.error) && <p className="no-result">{t.files.searchFailed}</p>}
    </div>
  );
  return { active, navigate, view };
}

export function TaskCopies({ app }: { app: Workspace }) {
  const {
    projectPanel: { index },
    t,
  } = app;
  const copies = index.items.filter(
    (item) =>
      item.worktree &&
      index.workspaceIds.includes(item.id) &&
      (item.worktree.attached || ["queued", "provisioning", "running"].includes(item.status)),
  );
  if (!copies.length) return null;
  return (
    <section className="task-copies">
      <div className="section-heading">{t.files.copies}</div>
      {copies.map((item) => {
        const review =
          item.worktree?.attached &&
          ["review", "failed", "interrupted", "canceled"].includes(item.status);
        return (
          <button
            key={item.id}
            disabled={app.busy}
            className="global-hit"
            data-state={item.status}
            title={item.worktree!.branch}
            onClick={() => app.openTask(item.id, review)}
          >
            <GitBranch />
            <span>
              <strong>{item.title}</strong>
              <small>
                {t.taskState[item.status as keyof typeof t.taskState] ?? t.failed} ·{" "}
                {item.worktree!.branch}
              </small>
            </span>
          </button>
        );
      })}
    </section>
  );
}
