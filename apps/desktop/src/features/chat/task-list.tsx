import { useLocale, useTranslations } from "@kipivo/i18n/desktop";
import { AlertCircle, ArrowUpRight, Check, FileDiff, Pause, Play, Plus, X } from "lucide-react";
import { useState } from "react";
import { BackgroundTasks } from "./background-tasks.tsx";
import { titleOf, type Task } from "./library.ts";
import { lastIncident, needsAcceptance, outstanding, type Proposal } from "./proposals.ts";
import { TaskForm } from "./task-form.tsx";
import { Elapsed } from "./timeline.tsx";
import type { ChatController } from "./use-chat.ts";

export function attentionCount(chat: ChatController) {
  return (
    outstanding(chat.work.desk.current, chat.reviews) +
    chat.otherAttention.reduce((n, item) => n + item.count, 0)
  );
}

export function TaskList({
  chat,
  jump,
  review,
  settings,
}: {
  chat: ChatController;
  jump: (at: number) => void;
  review: (p: Proposal) => void;
  settings: () => void;
}) {
  const t = useTranslations("app");
  const { locale } = useLocale();
  const { live, current, paused } = chat.work.desk;
  const [creating, setCreating] = useState(false);
  const { tasks } = current;
  const queued = tasks.filter((t) => t.status === "queued");
  const waiting = tasks.filter(needsAcceptance);
  const completed = tasks.filter((t) => t.status === "done" || t.status === "canceled");
  const proposals = chat.reviews.filter((p) => !p.decision);
  const failed = lastIncident(current);
  const showEmpty = !attentionCount(chat) && !chat.background?.tasks.length;
  const run = tasks.find((t) => t.id === live?.task);
  function render(item: Task) {
    const result = current.runs.find((r) => r.at === item.at);
    const pending = item.status === "blocked" || item.status === "queued";
    const dependency =
      item.after &&
      !tasks.some((t) => t.id === item.after && (t.status === "review" || t.status === "done"));
    return (
      <li key={item.id} className="space-y-2 border-b border-line py-3 last:border-0">
        <div className="flex items-center gap-1.5 text-xs text-secondary">
          <span className="shrink-0">{t(`tasks.${item.role}`)}</span>·
          <span className="truncate">{item.owner}</span>
          <span className="ml-auto shrink-0">
            {t(item.status === "review" ? "tasks.needsReview" : `tasks.${item.status}`)}
          </span>
        </div>
        <p className="line-clamp-4 wrap-anywhere whitespace-pre-wrap" title={item.goal}>
          {item.goal}
        </p>
        {item.criteria && (
          <p className="studio-note wrap-anywhere">
            <strong className="font-medium">{t("tasks.criteria")}</strong> · {item.criteria}
          </p>
        )}
        {item.due && (
          <time className="studio-note block">{new Date(item.due).toLocaleString(locale)}</time>
        )}
        {item.afterTurn !== undefined && pending && (
          <p className="studio-note">{t("tasks.afterReply")}</p>
        )}
        {dependency && pending && <p className="studio-note">{t("tasks.dependency")}</p>}
        <div className="-mx-1.5 flex flex-wrap gap-1 [&_.tool]:px-1.5 [&_.tool]:text-xs">
          {result && (
            <button className="tool" onClick={() => jump(result.at)}>
              <ArrowUpRight />
              {t("tasks.proof")}
            </button>
          )}
          {item.status === "review" && (
            <button
              className="tool text-accent"
              onClick={() => chat.updateTask(item, "done")}
              disabled={!result || result.status !== "done"}
            >
              <Check />
              {t("tasks.accept")}
            </button>
          )}
          {item.status === "blocked" && (
            <button
              className="tool"
              disabled={chat.blocked || chat.detached || !!dependency}
              onClick={() => chat.updateTask(item, "queued")}
            >
              <Play />
              {t("tasks.requeue")}
            </button>
          )}
          {pending && (
            <button
              className="tool"
              disabled={chat.blocked}
              onClick={() => chat.updateTask(item, "canceled")}
            >
              <X />
              {t("tasks.cancel")}
            </button>
          )}
          {item.status === "running" && (
            <button className="tool" onClick={() => void chat.composer.stop()}>
              {t("stop")}
            </button>
          )}
        </div>
      </li>
    );
  }
  return (
    <div className="space-y-5 p-4">
      {chat.background && (
        <BackgroundTasks service={chat.background} chat={chat} settings={settings} />
      )}
      <div className="space-y-2">
        {chat.background && (
          <>
            <h3 className="font-medium">{t("tasks.inChat")}</h3>
            <p className="studio-note">{t("tasks.inChatHint")}</p>
          </>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            className="studio-primary"
            disabled={chat.blocked || chat.detached}
            onClick={() => setCreating(true)}
          >
            <Plus />
            {t("tasks.start")}
          </button>
          {queued.length > 0 && (
            <button
              className="tool"
              disabled={chat.blocked}
              onClick={() => chat.work.pause(!paused)}
            >
              {paused ? <Play /> : <Pause />}
              {t(paused ? "tasks.resume" : "tasks.pause")}
            </button>
          )}
        </div>
      </div>
      {live && (
        <section>
          <h3 className="studio-section">
            <span className="size-1.5 rounded-full bg-accent motion-safe:animate-pulse" />
            {t("tasks.runningTitle")} · <Elapsed run={live} />
          </h3>
          {!run && (
            <button
              className="tool -ml-2"
              disabled={chat.transcript.phase === "stopping"}
              onClick={() => void chat.composer.stop()}
            >
              {t("stop")}
            </button>
          )}
          {run ? (
            <ul>{render(run)}</ul>
          ) : (
            <button className="studio-row -mx-2" onClick={() => jump(live.at)}>
              <ArrowUpRight />
              <span className="truncate">{current.messages[live.at]?.text}</span>
            </button>
          )}
        </section>
      )}
      {(failed || proposals.length > 0 || waiting.length > 0 || showEmpty) && (
        <section>
          <h3 className="studio-section">{t("tasks.attention")}</h3>
          {failed && (
            <div className="flex items-center gap-2">
              <button
                className="studio-row -ml-2 min-w-0 flex-1 text-accent"
                onClick={() => jump(failed.at)}
              >
                <AlertCircle />
                <span className="truncate">{current.messages[failed.at]?.text}</span>
              </button>
              <button
                className="tool"
                aria-label={t("tasks.acknowledge")}
                title={t("tasks.acknowledge")}
                onClick={() =>
                  chat.work.editCurrent((thread) => ({
                    ...thread,
                    runs: thread.runs.map((r) =>
                      r.at === failed.at ? { ...r, acknowledged: true } : r,
                    ),
                  }))
                }
              >
                <Check />
              </button>
            </div>
          )}
          {proposals.map((p) => (
            <button
              key={p.key}
              className="studio-row -mx-2"
              onClick={() => review(p)}
              disabled={chat.busy || chat.blocked || chat.detached}
            >
              <FileDiff />
              <span className="truncate">
                {t("changes.pending")} · {p.patch.split("\n")[0]?.slice(6)}
              </span>
            </button>
          ))}
          <ul>{waiting.map(render)}</ul>
          {showEmpty && (
            <p className="studio-note mt-2">
              {t(tasks.length || current.runs.length ? "tasks.nothing" : "tasks.empty")}
            </p>
          )}
        </section>
      )}
      {chat.otherAttention.length > 0 && (
        <section>
          <h3 className="studio-section mb-2">{t("tasks.otherChats")}</h3>
          {chat.otherAttention.map(({ thread, count }) => (
            <button
              className="studio-row w-full"
              key={thread.id}
              disabled={chat.blocked || chat.busy}
              onClick={() => void chat.openThread(thread)}
            >
              <ArrowUpRight />
              <span className="min-w-0 flex-1 text-left">
                <span className="block truncate">{titleOf(thread)}</span>
                <span className="studio-note block truncate">
                  {chat.work.desk.projects.find((p) => p.key === thread.project)?.label ??
                    t("studio.scratch")}
                </span>
              </span>
              <span className="text-accent">{count}</span>
            </button>
          ))}
        </section>
      )}
      {queued.length > 0 && (
        <section>
          <h3 className="studio-section">
            {t(paused ? "tasks.paused" : "tasks.next")} · {queued.length}
          </h3>
          {proposals.length > 0 && <p className="studio-note mt-2">{t("tasks.reviewWait")}</p>}
          <ul>{queued.map(render)}</ul>
        </section>
      )}
      {completed.length > 0 && (
        <details>
          <summary className="cursor-pointer text-xs text-secondary">
            {t("tasks.history")} · {completed.length}
          </summary>
          <ul>{completed.toReversed().map(render)}</ul>
        </details>
      )}
      {creating && <TaskForm chat={chat} close={() => setCreating(false)} />}
    </div>
  );
}
