import { useTranslations } from "@kipivo/i18n/desktop";
import { Check, FileDiff, GitBranch, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { workspace, type Inspection } from "../../lib/agent.js";
import { Dialog } from "./dialog.js";
import { maxMemoryLength, type Memory } from "./library.js";
import type { Proposal } from "./proposals.js";
import { Diff } from "./review.js";
import { Step } from "./timeline.js";
import type { ChatController } from "./use-chat.js";

function FileView({ project, path, close }: { project: string; path: string; close: () => void }) {
  const t = useTranslations("app");
  const [data, setData] = useState<Extract<Inspection, { type: "diff" }> | null | "error">(null);
  const [tab, setTab] = useState<"diff" | "before" | "after">("diff");
  useEffect(() => {
    let ignore = false;
    void workspace
      .inspect(project, { type: "diff", path })
      .then((result) => {
        if (!ignore) setData(result.type === "diff" ? result : "error");
      })
      .catch(() => {
        if (!ignore) setData("error");
      });
    return () => {
      ignore = true;
    };
  }, [project, path]);
  return (
    <Dialog title={path} close={close} placement="wide">
      {data && data !== "error" ? (
        <>
          <div className="flex flex-wrap items-center gap-1 border-b border-line px-3 py-2">
            {(["diff", "before", "after"] as const).map((view) => (
              <button
                key={view}
                aria-pressed={view === tab}
                className="tool aria-pressed:bg-hover aria-pressed:text-ink"
                onClick={() => setTab(view)}
                disabled={view !== "diff" && data[view] === null}
              >
                {t(`changes.${view}`)}
              </button>
            ))}
          </div>
          <div className="studio-body">
            {tab === "diff" ? (
              <Diff text={data.text} />
            ) : (
              <pre dir="ltr" className="studio-diff px-4">
                {data[tab]}
              </pre>
            )}
            {tab === "diff" && data.truncated && (
              <p className="studio-note p-4">{t("changes.omitted")}</p>
            )}
          </div>
        </>
      ) : (
        <p className="studio-note p-4">
          {t(data === "error" ? "changes.fileError" : "changes.loading")}
        </p>
      )}
    </Dialog>
  );
}

function GitChanges({ project, version }: { project: string; version: number }) {
  const t = useTranslations("app");
  const [data, setData] = useState<Extract<Inspection, { type: "changes" }> | null | "error">(null);
  const [refresh, setRefresh] = useState(0);
  const [path, setPath] = useState("");
  useEffect(() => {
    let ignore = false;
    setData(null);
    void workspace
      .inspect(project, { type: "changes" })
      .then((result) => {
        if (!ignore) setData(result.type === "changes" ? result : "error");
      })
      .catch(() => {
        if (!ignore) setData("error");
      });
    return () => {
      ignore = true;
    };
  }, [project, refresh, version]);
  const labels = {
    added: "changes.added",
    deleted: "changes.deleted",
    modified: "changes.modified",
    other: "changes.other",
  } as const;
  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between gap-3">
        <h3 className="font-medium">{t("changes.workspace")}</h3>
        <button
          className="tool -mr-2"
          aria-label={t("changes.refresh")}
          disabled={data === null}
          onClick={() => setRefresh((i) => i + 1)}
        >
          <RefreshCw />
        </button>
      </div>
      <p className="studio-note">{t("changes.scope")}</p>
      {!data || data === "error" ? (
        <p role="status" className="studio-note py-3">
          {t(data === "error" ? "changes.error" : "changes.loading")}
        </p>
      ) : (
        <>
          <div className="flex items-center gap-2 py-1.5 text-xs">
            <GitBranch size={14} />
            <bdi className="truncate">{data.branch ?? "HEAD"}</bdi>
            <span className="ml-auto text-emerald-700 tabular-nums dark:text-emerald-400">
              +{data.files.reduce((n, f) => n + (f.added ?? 0), 0)}
            </span>
            <span className="text-accent tabular-nums">
              −{data.files.reduce((n, f) => n + (f.removed ?? 0), 0)}
            </span>
          </div>
          {!data.files.length && <p className="studio-note py-2">{t("changes.empty")}</p>}
          <ul className="-mx-2">
            {data.files.map((file) => (
              <li key={file.path}>
                <button
                  className="studio-row w-full text-xs"
                  title={file.path}
                  onClick={() => setPath(file.path)}
                >
                  <FileDiff className="text-secondary" />
                  <bdi className="truncate">{file.path}</bdi>
                  <span className="ml-auto shrink-0 text-secondary">
                    {t(labels[file.status as keyof typeof labels] ?? labels.other)}
                  </span>
                  {file.added !== null && (
                    <span className="text-emerald-700 tabular-nums dark:text-emerald-400">
                      +{file.added}
                    </span>
                  )}
                  {file.removed !== null && (
                    <span className="text-accent tabular-nums">−{file.removed}</span>
                  )}
                </button>
              </li>
            ))}
          </ul>
          {data.truncated && <p className="studio-note">{t("changes.omitted")}</p>}
        </>
      )}
      {path && <FileView project={project} path={path} close={() => setPath("")} />}
    </section>
  );
}

export function Changes({
  chat,
  review,
}: {
  chat: ChatController;
  review: (proposal: Proposal) => void;
}) {
  const t = useTranslations("app");
  const { current, live } = chat.work.desk;
  const checks = (live ?? current.runs.at(-1))?.steps.filter((s) => s.kind === "check") ?? [];
  return (
    <div className="space-y-5 p-4">
      {chat.folder && current.project ? (
        <GitChanges project={current.project} version={current.updated} />
      ) : (
        <div>
          <p className="studio-note mb-2">{t("changes.noFolder")}</p>
          <button
            className="tool -ml-2"
            disabled={chat.busy || chat.blocked}
            onClick={() => void chat.reset("choose")}
          >
            {t(chat.detached ? "studio.connect" : "folder")}
          </button>
        </div>
      )}
      {chat.reviews.length > 0 && (
        <section className="space-y-1 border-t border-line pt-4">
          {chat.reviews.map((p) => (
            <button
              key={p.key}
              className="studio-row"
              disabled={!!p.decision || chat.detached || chat.busy || chat.blocked}
              onClick={() => review(p)}
            >
              {p.decision ? <Check /> : <FileDiff />}
              <span className="truncate">
                {t(p.decision ? `changes.${p.decision}` : "changes.pending")} ·{" "}
                <bdi>{p.patch.split("\n")[0]?.slice(6)}</bdi>
              </span>
            </button>
          ))}
        </section>
      )}
      <section className="space-y-2 border-t border-line pt-4">
        <h3 className="font-medium">{t("timeline.verification")}</h3>
        {checks.length ? (
          checks.map((s) => <Step key={s.id} step={s} />)
        ) : (
          <p className="studio-note">{t("timeline.noChecks")}</p>
        )}
      </section>
    </div>
  );
}

const memorySaveDebounceMs = 250;

function ProjectMemoryEditor({ initial, save }: { initial: Memory; save: (next: Memory) => void }) {
  const t = useTranslations("app");
  const [draft, setDraft] = useState(initial);
  const dirty = useRef<Memory | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const saveRef = useRef(save);

  useEffect(() => {
    saveRef.current = save;
  }, [save]);

  function flush() {
    clearTimeout(timer.current);
    timer.current = undefined;
    if (dirty.current) {
      const pending = dirty.current;
      dirty.current = null;
      saveRef.current(pending);
    }
  }

  useEffect(() => () => flush(), []);

  function edit(key: keyof Memory, value: string) {
    const next = { ...draft, [key]: value };
    setDraft(next);
    dirty.current = next;
    clearTimeout(timer.current);
    timer.current = setTimeout(flush, memorySaveDebounceMs);
  }

  return (
    <div className="space-y-4 p-4">
      <p className="studio-note">{t("memory.hint")}</p>
      {(["goal", "constraints", "decisions", "references"] as const).map((key) => (
        <label className="block space-y-1.5" key={key}>
          <span className="font-medium">{t(`memory.${key}`)}</span>
          <textarea
            rows={3}
            maxLength={maxMemoryLength}
            className="studio-input resize-y"
            value={draft[key]}
            onBlur={flush}
            onChange={(e) => edit(key, e.target.value)}
          />
        </label>
      ))}
    </div>
  );
}

export function ProjectMemory({ chat }: { chat: ChatController }) {
  const t = useTranslations("app");
  const { project, memory } = chat.work;
  if (!project) return <p className="studio-note p-4">{t("memory.empty")}</p>;
  return <ProjectMemoryEditor key={project.key} initial={project.memory} save={memory} />;
}
