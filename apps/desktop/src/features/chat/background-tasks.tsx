import { maxTitle, type Detail, type Task } from "@kipivo/client/tasks";
import { useLocale, useTranslations } from "@kipivo/i18n/desktop";
import {
  AlertCircle,
  CalendarClock,
  Check,
  ChevronRight,
  Folder,
  ListPlus,
  Play,
  Plus,
  RefreshCw,
  Square,
  Trash2,
} from "lucide-react";
import { lazy, Suspense, useEffect, useState, type FormEvent } from "react";
import { promptLimit } from "../../lib/agent.js";
import { Dialog } from "./dialog.js";
import { pending, type Background } from "./use-background.js";
import type { ChatController } from "./use-chat.js";

const Response = lazy(() => import("./response.js"));

type Props = { service: Background; chat: ChatController };
type Panel = { service: Background; close: () => void };

function Problem({ service }: { service: Background }) {
  const t = useTranslations("app");
  return service.error ? (
    <p className="studio-note text-accent" role="alert">
      {t(`background.error.${service.error}`)}
    </p>
  ) : null;
}

function NewTask({ service, chat, close }: Props & Panel) {
  const t = useTranslations("app");
  const [id] = useState(() => crypto.randomUUID());
  const [title, setTitle] = useState("");
  const [goal, setGoal] = useState("");
  const [when, setWhen] = useState("");
  const [invalid, setInvalid] = useState(false);
  const [provider, setProvider] = useState(
    chat.selection.model.connectionId ?? chat.profiles[0]?.id ?? "",
  );
  const project = chat.work.desk.current.project;
  const disabled =
    service.busy ||
    chat.blocked ||
    chat.detached ||
    !project ||
    !title.trim() ||
    !goal.trim() ||
    !chat.profiles.some((p) => p.id === provider);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (disabled || !project) return;
    const dueAt = when ? Date.parse(when) : null;
    if (dueAt !== null && (!Number.isFinite(dueAt) || dueAt <= Date.now())) {
      setInvalid(true);
      return;
    }
    if (
      await service.change({
        type: "submit",
        id,
        title: title.trim(),
        goal: goal.trim(),
        project,
        provider,
        dueAt,
      })
    )
      close();
  }

  return (
    <Dialog title={t("background.new")} close={close} lock={service.busy}>
      <form className="flex min-h-0 flex-col" onSubmit={submit}>
        <div className="studio-body space-y-4 p-5">
          <div className="studio-section">
            <Folder className="size-4 shrink-0" />
            <span className="truncate">{chat.folder}</span>
          </div>
          <label className="studio-field">
            {t("background.name")}
            <input
              data-initial
              className="studio-input"
              required
              maxLength={maxTitle}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>
          <label className="studio-field">
            {t("tasks.goal")}
            <textarea
              className="studio-input resize-y"
              required
              rows={4}
              maxLength={promptLimit}
              value={goal}
              onChange={(e) => setGoal(e.target.value)}
            />
          </label>
          <fieldset className="min-w-0">
            <legend className="mb-1.5 text-[13px] font-medium">{t("tasks.model")}</legend>
            <div className="max-h-32 divide-y divide-line overflow-y-auto rounded-lg border border-line bg-surface">
              {chat.profiles.map((p) => (
                <label
                  className="flex cursor-pointer items-center gap-2 px-2.5 py-2 text-[13px] hover:bg-hover"
                  key={p.id}
                >
                  <input
                    className="shrink-0 accent-accent"
                    name="provider"
                    type="radio"
                    value={p.id}
                    checked={provider === p.id}
                    onChange={() => setProvider(p.id)}
                  />
                  <span className="min-w-0 truncate" title={p.name + " · " + p.model}>
                    {p.name} <span className="text-secondary">· {p.model}</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          <label className="studio-field">
            {t("tasks.when")}
            <input
              className="studio-input"
              type="datetime-local"
              value={when}
              onChange={(e) => {
                setWhen(e.target.value);
                setInvalid(false);
              }}
            />
          </label>
          {invalid && (
            <p className="studio-note text-accent" role="alert">
              {t("tasks.timerInvalid")}
            </p>
          )}
          <p className="studio-note">{t("background.schedule")}</p>
          <p className="studio-note">{t("background.privacy")}</p>
          <Problem service={service} />
        </div>
        <div className="flex justify-end gap-2 border-t border-line px-5 py-3">
          <button type="button" className="tool" onClick={close} disabled={service.busy}>
            {t("studio.cancel")}
          </button>
          <button className="studio-primary" type="submit" disabled={disabled}>
            {when ? <CalendarClock /> : <ListPlus />}
            {t(when ? "background.scheduled" : "background.submit")}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function TaskDetail({ task, service, close }: Panel & { task: Task }) {
  const t = useTranslations("app");
  const { locale } = useLocale();
  const [removing, setRemoving] = useState(false);
  const [detail, setDetail] = useState<Detail | null>();
  const { id, attempt, status } = task;
  const { get } = service;
  useEffect(() => {
    let disposed = false;
    void get(id).then(
      (result) => {
        if (!disposed) setDetail(result);
      },
      () => {
        if (!disposed) setDetail(null);
      },
    );
    return () => {
      disposed = true;
    };
  }, [get, id, attempt, status]);
  const retryable = status === "interrupted" || status === "failed";
  async function act(type: "retry" | "cancel" | "remove") {
    if (await service.change({ type, id, attempt })) close();
  }
  return (
    <Dialog title={t("background.detail")} placement="wide" close={close} lock={service.busy}>
      <div className="studio-body space-y-4 p-5 [overflow-wrap:anywhere]">
        <div>
          <h3 className="mb-1 font-medium">{task.title || t("background.untitled")}</h3>
          <p className="studio-note">
            {task.project} · {task.model} · {t("background.attempt", { count: attempt })}
          </p>
          <p className="studio-note">
            {t(`background.status.${status}`)} · {new Date(task.updatedAt).toLocaleString(locale)}
            {task.activity && " · " + t(`background.activity.${task.activity}`)}
          </p>
          {status === "queued" && task.dueAt !== null && (
            <p className="studio-note">
              {t("tasks.scheduled")} · {new Date(task.dueAt).toLocaleString(locale)}
            </p>
          )}
        </div>
        {detail === null ? (
          <p role="alert">{t("background.issue")}</p>
        ) : !detail ? (
          <p className="studio-note">{t("background.loading")}</p>
        ) : (
          <>
            <section>
              <h4 className="studio-section mb-1">{t("tasks.goal")}</h4>
              <p className="select-text whitespace-pre-wrap">{detail.goal}</p>
            </section>
            {detail.answer && (
              <section>
                <h4 className="studio-section mb-1">{t("background.result")}</h4>
                <Suspense
                  fallback={<p className="select-text whitespace-pre-wrap">{detail.answer}</p>}
                >
                  <Response text={detail.answer} />
                </Suspense>
              </section>
            )}
          </>
        )}
        {status === "interrupted" && <p className="text-accent">{t("background.interruption")}</p>}
        {task.error && <p className="text-accent">{t(`background.failure.${task.error}`)}</p>}
        <Problem service={service} />
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line px-5 py-3">
        {pending(task) ? (
          <button className="tool" disabled={service.busy} onClick={() => void act("cancel")}>
            <Square />
            {t("tasks.cancel")}
          </button>
        ) : removing ? (
          <>
            <p className="studio-note mr-auto">{t("background.confirmRemove")}</p>
            <button className="tool" disabled={service.busy} onClick={() => setRemoving(false)}>
              {t("studio.cancel")}
            </button>
            <button
              className="studio-primary"
              disabled={service.busy}
              onClick={() => void act("remove")}
            >
              {t("background.remove")}
            </button>
          </>
        ) : (
          <>
            <button
              className="tool mr-auto"
              disabled={service.busy}
              onClick={() => setRemoving(true)}
            >
              <Trash2 />
              {t("background.remove")}
            </button>
            {retryable && (
              <button
                className="studio-primary"
                disabled={service.busy || !detail}
                onClick={() => void act("retry")}
              >
                <RefreshCw />
                {t("tasks.retry")}
              </button>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}

export function BackgroundTasks({ service, chat, settings }: Props & { settings: () => void }) {
  const t = useTranslations("app");
  const { locale } = useLocale();
  const [panel, setPanel] = useState<string | null>(null);
  const { refresh } = service;
  useEffect(() => {
    refresh();
  }, [refresh]);
  const online = service.status === "online";
  const selected = service.tasks.find((task) => task.id === panel);
  const open = (next: string | null) => {
    service.clearError();
    setPanel(next);
  };
  const close = () => open(null);
  const ready = chat.work.desk.current.project && !chat.detached;
  const busy = service.busy || service.status === "connecting";
  const current = service.tasks.filter(
    (task) => task.status !== "completed" && task.status !== "canceled",
  );
  const history = service.tasks.filter(
    (task) => task.status === "completed" || task.status === "canceled",
  );
  function row(task: Task) {
    const scheduled = task.status === "queued" && task.dueAt !== null;
    const failed = task.status === "failed" || task.status === "interrupted";
    const completed = task.status === "completed";
    return (
      <li key={task.id}>
        <button className="studio-row w-full" onClick={() => open(task.id)}>
          {failed ? (
            <AlertCircle className="text-accent" />
          ) : scheduled ? (
            <CalendarClock />
          ) : completed ? (
            <Check />
          ) : (
            <span className="grid size-[15px] shrink-0 place-items-center">
              <span
                className={
                  task.status === "running"
                    ? "size-1.5 rounded-full bg-accent motion-safe:animate-pulse"
                    : "size-1.5 rounded-full bg-secondary/50"
                }
              />
            </span>
          )}
          <span className="min-w-0 flex-1">
            <span className="block truncate">{task.title || t("background.untitled")}</span>
            <span className="studio-note block truncate">
              {scheduled
                ? new Date(task.dueAt!).toLocaleString(locale)
                : task.activity
                  ? t(`background.activity.${task.activity}`)
                  : t(`background.status.${task.status}`)}{" "}
              · {task.project} · {task.model}
            </span>
          </span>
          <ChevronRight className="text-secondary" />
        </button>
      </li>
    );
  }
  return (
    <section className="space-y-2 border-b border-line pb-4" aria-label={t("background.title")}>
      <div className="flex flex-wrap items-center justify-between gap-1">
        <h3 className="font-medium">{t("background.title")}</h3>
        <span className="studio-section">
          <span
            className={
              online
                ? "size-1.5 rounded-full bg-emerald-500"
                : "size-1.5 rounded-full bg-secondary/50"
            }
          />
          {t(`background.${service.status}`)}
        </span>
      </div>
      <p className="studio-note">
        {t("background.intro")} {service.status === "offline" && t("background.resume")}
      </p>
      <div className="flex flex-wrap gap-1">
        <button
          className="studio-row bg-hover"
          disabled={busy || chat.blocked || ((!ready || !chat.profiles.length) && chat.busy)}
          onClick={() => {
            if (!chat.profiles.length) settings();
            else if (!ready) void chat.reset("choose");
            else open("new");
          }}
        >
          {!chat.profiles.length ? (
            <>
              <Plus />
              {t("providers.connect")}
            </>
          ) : !ready ? (
            <>
              <Folder />
              {t("chooseFolder")}
            </>
          ) : (
            <>
              <Plus />
              {t("background.new")}
            </>
          )}
        </button>
        {service.status === "unavailable" ? (
          <button className="tool" disabled={busy} onClick={refresh}>
            <RefreshCw />
            {t("retry")}
          </button>
        ) : (
          <button
            className="tool"
            disabled={busy}
            onClick={() => (online ? open("stop") : void service.change({ type: "start" }))}
          >
            {online ? <Square /> : <Play />}
            {t(online ? "background.stop" : "background.start")}
          </button>
        )}
      </div>
      {!chat.profiles.length ? (
        <p className="studio-note">{t("background.setup")}</p>
      ) : (
        !ready && <p className="studio-note">{t("background.folder")}</p>
      )}
      {!selected && panel !== "new" && panel !== "stop" && <Problem service={service} />}
      {current.length > 0 && <ul className="max-h-64 overflow-y-auto">{current.map(row)}</ul>}
      {history.length > 0 && (
        <details>
          <summary className="cursor-pointer text-xs text-secondary">
            {t("tasks.history")} · {history.length}
          </summary>
          <ul className="max-h-64 overflow-y-auto">{history.map(row)}</ul>
        </details>
      )}
      {panel === "new" && <NewTask chat={chat} service={service} close={close} />}
      {selected && (
        <TaskDetail
          key={selected.id + selected.attempt}
          task={selected}
          service={service}
          close={close}
        />
      )}
      {panel === "stop" && (
        <Dialog title={t("background.stopTitle")} close={close} lock={service.busy}>
          <div className="space-y-3 p-5">
            <p>{t("background.stopHelp")}</p>
            <Problem service={service} />
          </div>
          <div className="flex justify-end gap-2 border-t border-line px-5 py-3">
            <button className="tool" data-initial disabled={service.busy} onClick={close}>
              {t("studio.cancel")}
            </button>
            <button
              className="studio-primary"
              disabled={service.busy}
              onClick={async () => {
                if (await service.change({ type: "stop" })) close();
              }}
            >
              {t("background.stop")}
            </button>
          </div>
        </Dialog>
      )}
    </section>
  );
}
