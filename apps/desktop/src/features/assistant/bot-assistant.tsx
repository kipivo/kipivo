import { ExecutorTest } from "../bot/bot-context-preview";
import { BotOperations } from "./bot-operations";
import {
  assistantUpdates,
  assistantInbox,
  assistantTarget,
  assistantViews,
  reminderOptions,
  type AssistantView,
} from "../../lib/assistant-inbox";
import type { CoreRpcClient } from "@kipivo/client";
import type { AssistantPolicy, Bot, Insight } from "@kipivo/protocol/domain";
import { useLocale, useTranslations } from "@kipivo/i18n/desktop";
import { Button } from "@kipivo/ui/web";
import { useEffect, useRef, useState } from "react";
import { botField as field } from "../bot/bot-settings";

type API = CoreRpcClient["assistant"];
type Report = Awaited<ReturnType<API["report"]>>;
type Choice = Awaited<ReturnType<API["executors"]>>[number];
export type Selection = { executor: string; resume: boolean; revision: string; key: string };
const panel = "space-y-2 rounded-lg border border-border bg-card p-4";
const muted = "text-xs text-muted-foreground";
const row = "flex flex-wrap items-center gap-2";

export function ExecutorPicker({
  modelRevision,
  run,
  rpc,
  bot,
  turnId,
  projectId,
  value,
  onChange,
}: {
  modelRevision?: string;
  run: (id: string) => void;
  rpc: CoreRpcClient;
  bot: Bot;
  turnId: string;
  projectId: string;
  value?: Selection;
  onChange: (value?: Selection) => void;
}) {
  const t = useTranslations();
  const [choices, setChoices] = useState<Choice[]>([]);
  const [error, setError] = useState(false);
  useEffect(() => {
    let live = true;
    rpc.assistant
      .executors({ workspaceId: bot.workspaceId, botId: bot.id, turnId, projectId })
      .then(
        (list) => {
          if (live) setChoices(list);
        },
        () => {
          if (live) setError(true);
        },
      );
    return () => {
      live = false;
    };
  }, [rpc, bot, turnId, projectId]);
  const choice = choices.find((c) => c.id === value?.executor);
  return (
    <div className="space-y-1">
      <label>
        {t("assistant.executor")}
        <select
          className={field}
          value={value?.executor ?? "pi"}
          onChange={(e) => {
            const selected = choices.find((c) => c.id === e.target.value);
            onChange(
              selected
                ? {
                    key: JSON.stringify([bot.id, turnId, projectId, bot.environment]),
                    executor: selected.id,
                    revision: selected.revision,
                    resume: false,
                  }
                : undefined,
            );
          }}
        >
          <option value="pi">Pi · {bot.modelProfile}</option>
          {choices.map((c) => (
            <option key={c.id} value={c.id}>
              {c.label} · {c.binary} · {t(c.available ? "assistant.detected" : "assistant.unknown")}
            </option>
          ))}
        </select>
      </label>
      {error && <p role="alert">{t("assistant.error")}</p>}
      {(!value || choice) && (
        <ExecutorTest
          key={choice?.revision ?? modelRevision ?? bot.modelProfile}
          modelRevision={modelRevision}
          rpc={rpc}
          bot={bot}
          projectId={projectId}
          turnId={turnId}
          choice={choice}
          run={run}
        />
      )}
      {choice && <p className={muted}>{t("assistant.sandbox")}</p>}
      {choice?.session && value && (
        <label className={row}>
          <input
            type="checkbox"
            checked={value.resume}
            onChange={(e) => onChange({ ...value, resume: e.target.checked })}
          />
          {t("assistant.reuse")}
        </label>
      )}
    </div>
  );
}
type Props = {
  rpc: CoreRpcClient;
  bot: Bot;
  open: (thread: string) => void;
  job: (id: string) => void;
  draft?: (value: string, thread: string, projectId?: string) => void;
  focus?: string;
  run: (id: string) => void;
};
export function BotAssistantPane({ rpc, bot, open, job, draft, focus, run }: Props) {
  const t = useTranslations(),
    api = rpc.assistant;
  const scope = { workspaceId: bot.workspaceId, botId: bot.id };
  const { locale } = useLocale();
  const [permission, setPermission] = useState(
    () => typeof Notification !== "undefined" && Notification.permission === "granted",
  );
  const [report, setReport] = useState<Report>();
  const [tab, setTab] = useState<"review" | "goals" | "notes" | "operations" | "settings">(
    "review",
  );
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(false),
    [view, setView] = useState<AssistantView>("inbox"),
    [query, setQuery] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const focusRef = useRef<HTMLElement>(null);
  const [requested, setRequested] = useState(focus);
  const { rows, byView, ids } = assistantInbox(report?.events ?? [], view, query, now, requested);
  useEffect(() => {
    if (!report || tab !== "review") return;
    const next = byView.later.map((e) => Date.parse(e.remindAt!)).sort((a, b) => a - b)[0];
    if (!next) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(1, next - Date.now() + 10));
    return () => clearTimeout(timer);
  }, [report, now, tab]);
  useEffect(() => {
    if (!requested || !report || tab !== "review") return;
    focusRef.current?.focus({ preventScroll: true });
    focusRef.current?.scrollIntoView({ block: "nearest" });
  }, [requested, !!report, tab]);
  const [criteria, setCriteria] = useState("");
  const [title, setTitle] = useState("");
  const [policy, setPolicy] = useState<AssistantPolicy>();
  const [days, setDays] = useState(90);
  const [topic, setTopic] = useState(""),
    [text, setText] = useState(""),
    [visibility, setVisibility] = useState<Insight["scope"]>("bot"),
    [folder, setFolder] = useState("");
  const generation = useRef(0);
  const alive = useRef(true);
  useEffect(() => {
    let live = true;
    alive.current = true;
    const token = ++generation.current;
    api.report({ workspaceId: bot.workspaceId, botId: bot.id }).then(
      (r) => {
        if (live && token === generation.current) setReport(r);
      },
      () => {
        if (live && token === generation.current) setError(true);
      },
    );
    return () => {
      live = false;
      alive.current = false;
    };
  }, [rpc, bot.id, bot.workspaceId]);
  useEffect(() => {
    if (tab !== "review" || busy || !report) return;
    let live = true;
    function update() {
      if (document.visibilityState === "hidden") return;
      const token = ++generation.current;
      void api.report({ workspaceId: bot.workspaceId, botId: bot.id }).then(
        (result) => {
          if (!live || token !== generation.current) return;
          setReport(result);
          setNow(Date.now());
        },
        () => {
          if (live && token === generation.current) setError(true);
        },
      );
    }
    assistantUpdates.addEventListener("changed", update);
    document.addEventListener("visibilitychange", update);
    return () => {
      live = false;
      assistantUpdates.removeEventListener("changed", update);
      document.removeEventListener("visibilitychange", update);
    };
  }, [rpc, bot.id, bot.workspaceId, busy, tab, !!report]);
  async function perform(fn: () => Promise<Report | void>) {
    if (busy) return;
    setError(false);
    generation.current++;
    setRequested(undefined);
    setNow(Date.now());
    setBusy(true);
    try {
      const result = await fn();
      if (alive.current && result) {
        setReport(result);
        assistantUpdates.dispatchEvent(new Event("refresh"));
      }
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  const p = policy ?? report?.policy;
  const model = report?.profiles.find((m) => m.name === bot.modelProfile);
  const unread = byView.inbox.length;
  const normalized = (s: string) => s.normalize("NFKC").trim().toLowerCase();
  const conflict = (key: string, value: string, type: Insight["scope"], id?: string | null) =>
    report?.insights.find(
      (i) =>
        i.state === "accepted" &&
        i.scope === type &&
        i.projectId === (id ?? null) &&
        (normalized(i.key) === normalized(key) || normalized(i.text) === normalized(value)),
    );
  const projectId = visibility === "project" ? folder : undefined;
  const old = conflict(topic, text, visibility, projectId);
  const replace = (i?: Insight) => (i ? { replaceId: i.id, replaceVersion: i.version } : {});
  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-4 text-sm">
      <fieldset className="mx-auto min-w-0 max-w-3xl space-y-4" disabled={busy}>
        <div className={row}>
          {(["review", "goals", "notes", "operations", "settings"] as const).map((k) => (
            <Button
              key={k}
              size="sm"
              variant={tab === k ? "secondary" : "ghost"}
              onClick={() => setTab(k)}
            >
              {t(`assistant.${k}`)}
              {k === "review" && unread ? " · " + unread : ""}
            </Button>
          ))}
          <Button
            size="sm"
            className="ml-auto"
            variant="ghost"
            onClick={() => void perform(() => api.report(scope))}
          >
            {t("assistant.refresh")}
          </Button>
          {report?.policy.enabled && (
            <Button size="sm" onClick={() => void perform(() => api.scan(scope))}>
              {t("assistant.scan")}
            </Button>
          )}
        </div>
        {error && (
          <p role="alert" className="text-destructive">
            {t("assistant.error")}
          </p>
        )}
        {report && p && (
          <>
            {tab === "operations" && (
              <BotOperations
                rpc={rpc}
                bot={bot}
                job={job}
                run={run}
                report={report}
                enabled={report.policy.enabled}
              />
            )}
            {tab === "review" && (
              <>
                <details className={panel} open={!requested && byView.inbox.length === 0}>
                  <summary className="cursor-pointer font-medium">{t("assistant.today")}</summary>
                  <div className="overflow-x-auto">
                    <table className="w-full text-right text-xs">
                      <thead>
                        <tr>
                          <th />
                          {(
                            ["finished", "failed", "pending", "decisions", "progress"] as const
                          ).map((k) => (
                            <th className="p-1" key={k}>
                              {t(`assistant.${k}`)}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {report.daily.map((d) => (
                          <tr key={d.day} className="border-t border-border">
                            <th className="p-1 text-left font-normal">{d.day}</th>
                            <td>{d.finished}</td>
                            <td>{d.failed}</td>
                            <td>{d.pending}</td>
                            <td>{d.decisions}</td>
                            <td>{d.progress}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </details>
                {!report.policy.enabled && (
                  <Button variant="secondary" onClick={() => setTab("settings")}>
                    {t("assistant.enabled")}
                  </Button>
                )}
                <div className="space-y-2">
                  <div className={row}>
                    {assistantViews.map((key) => (
                      <Button
                        key={key}
                        size="sm"
                        variant={view === key ? "secondary" : "ghost"}
                        aria-pressed={view === key}
                        onClick={() => {
                          setRequested(undefined);
                          setView(key);
                          setNow(Date.now());
                        }}
                      >
                        {t(`assistant.${key}`)} · {byView[key].length}
                      </Button>
                    ))}
                  </div>
                  <div className={row}>
                    <input
                      type="search"
                      className={field + " min-w-40 flex-1"}
                      aria-label={t("assistant.search")}
                      placeholder={t("assistant.search")}
                      value={query}
                      onChange={(e) => {
                        setRequested(undefined);
                        setQuery(e.target.value);
                      }}
                    />
                    {ids.length > 1 && (
                      <Button
                        size="sm"
                        variant="ghost"
                        title={t("assistant.bulkHint")}
                        onClick={() => void perform(() => api.dismissMany({ ...scope, ids }))}
                      >
                        {t("assistant.dismissShown")} · {ids.length}
                      </Button>
                    )}
                  </div>
                </div>
                {requested && !rows.some((e) => e.id === requested) && (
                  <p role="status">{t("assistant.unavailableEvent")}</p>
                )}
                {!rows.length && <p className={muted}>{t("assistant.empty")}</p>}
                {rows.map((e) => {
                  const target = assistantTarget(e, report.goals);
                  const options = reminderOptions(e, now);
                  return (
                    <article
                      key={e.id}
                      ref={e.id === requested ? focusRef : undefined}
                      tabIndex={-1}
                      className={panel + (e.id === requested ? " ring-2 ring-primary" : "")}
                    >
                      <div className={row}>
                        <strong>{t(`assistant.kinds.${e.kind}`)}</strong>
                        <span className="ml-auto text-xs text-muted-foreground">
                          {new Date(e.at).toLocaleString()}
                        </span>
                      </div>
                      <p className={muted}>
                        {e.source} ·{" "}
                        {e.via === "pending" ? t("assistant.processing") : t(`assistant.${e.via}`)}
                        {e.delivery !== "pending" && " · " + t(`assistant.${e.delivery}`)}
                        {e.review && e.review !== "rules" && " · " + t(`assistant.${e.review}`)}
                      </p>
                      <p className="break-words font-medium">{e.subject}</p>
                      {view === "later" && e.remindAt && (
                        <p className={muted}>
                          {t("assistant.scheduled")} · {new Date(e.remindAt).toLocaleString()}
                        </p>
                      )}
                      <p>
                        {t(`assistant.${e.decision}`)}
                        {e.via === "model" ? " · " + e.reason : ""}
                      </p>
                      <p className="whitespace-pre-wrap break-words">{e.suggestion}</p>
                      <div className={row}>
                        {e.runId && (
                          <Button size="sm" onClick={() => run(e.runId!)}>
                            {t("assistant.run")}
                          </Button>
                        )}
                        {target && (
                          <Button size="sm" variant="secondary" onClick={() => open(target)}>
                            {t("assistant.open")}
                          </Button>
                        )}
                        {draft &&
                          e.suggestion &&
                          !e.read &&
                          e.via !== "pending" &&
                          e.kind !== "approval" && (
                            <Button
                              size="sm"
                              variant="secondary"
                              onClick={() => draft(e.suggestion, target, e.projectId)}
                            >
                              {t(target ? "assistant.draftThread" : "assistant.draftNew")}
                            </Button>
                          )}
                        {report.policy.enabled &&
                          (view === "later" ? (
                            <Button
                              size="sm"
                              variant="secondary"
                              onClick={() =>
                                void perform(() => api.snooze({ ...scope, id: e.id, minutes: 0 }))
                              }
                            >
                              {t("assistant.returnNow")}
                            </Button>
                          ) : (
                            options.length > 0 && (
                              <select
                                value=""
                                className="rounded border border-border bg-background p-1 text-xs"
                                aria-label={t("assistant.snooze")}
                                onChange={(event) => {
                                  const minutes = options.find(
                                    (n) => String(n) === event.target.value,
                                  );
                                  if (minutes)
                                    void perform(() => api.snooze({ ...scope, id: e.id, minutes }));
                                }}
                              >
                                <option value="" disabled>
                                  {t("assistant.snooze")}
                                </option>
                                {options.map((m) => (
                                  <option key={m} value={m}>
                                    {t(
                                      m === 15
                                        ? "assistant.soon"
                                        : m === 60
                                          ? "assistant.hour"
                                          : "assistant.hours",
                                    )}
                                  </option>
                                ))}
                              </select>
                            )
                          ))}
                        {!e.read && (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() =>
                              void perform(async () => {
                                await api.dismiss({ ...scope, id: e.id });
                                return api.report(scope);
                              })
                            }
                          >
                            {t("assistant.dismiss")}
                          </Button>
                        )}
                      </div>
                    </article>
                  );
                })}
              </>
            )}
            {tab === "settings" && (
              <section className={panel}>
                {(["enabled", "follow", "learn", "notify"] as const).map((k) => (
                  <label key={k} className={row}>
                    <input
                      type="checkbox"
                      checked={p[k]}
                      onChange={(e) => {
                        setPolicy({ ...p, [k]: e.target.checked });
                        if (
                          k === "notify" &&
                          e.target.checked &&
                          typeof Notification !== "undefined"
                        )
                          void Notification.requestPermission()
                            .then((status) => setPermission(status === "granted"))
                            .catch(() => setPermission(false));
                      }}
                    />
                    {t(`assistant.${k}`)}
                  </label>
                ))}
                <label className="block">
                  {p.notify && !permission && (
                    <span className="block text-muted-foreground">{t("plans.unavailable")}</span>
                  )}
                  {t("assistant.model")} · {t("assistant.calls")} {report.calls}
                  <select
                    className={field}
                    value={p.revision ?? ""}
                    onChange={(e) => {
                      const m = report.profiles.find((m) => m.revision === e.target.value);
                      setPolicy({ ...p, profile: m?.name ?? null, revision: m?.revision ?? null });
                    }}
                  >
                    <option value="">{t("assistant.rules")}</option>
                    {p.profile && !report.profiles.some((m) => m.revision === p.revision) && (
                      <option value={p.revision ?? ""} disabled>
                        {p.profile} · {t("assistant.unavailable")}
                      </option>
                    )}
                    {report.profiles.map((m) => (
                      <option key={m.name} disabled={!m.ready} value={m.revision}>
                        {m.name} · {m.endpoint} {m.local ? t("assistant.local") : ""}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block">
                  {t("assistant.reviewer")}
                  <select
                    className={field}
                    value={p.reviewer?.revision ?? ""}
                    onChange={(e) => {
                      const m = report.profiles.find((m) => m.revision === e.target.value);
                      setPolicy({
                        ...p,
                        reviewer: m ? { name: m.name, revision: m.revision } : null,
                      });
                    }}
                  >
                    <option value="">{t("assistant.rules")}</option>
                    {p.reviewer &&
                      !report.profiles.some((m) => m.revision === p.reviewer?.revision) && (
                        <option value={p.reviewer.revision} disabled>
                          {p.reviewer.name} · {t("assistant.unavailable")}
                        </option>
                      )}
                    {report.profiles.map((m) => (
                      <option key={m.name} disabled={!m.ready} value={m.revision}>
                        {m.name} · {m.endpoint}
                      </option>
                    ))}
                  </select>
                </label>
                <p className={muted}>{t("assistant.privacy")}</p>
                <div className="grid grid-cols-2 gap-2">
                  {(["limit", "hourly", "quietFrom", "quietUntil"] as const).map((k) => (
                    <label key={k}>
                      {t(`assistant.${k}`)}
                      <input
                        type="number"
                        className={field}
                        min={0}
                        max={k === "limit" ? 100 : k === "hourly" ? 20 : 23}
                        value={p[k]}
                        onChange={(e) => setPolicy({ ...p, [k]: Number(e.target.value) })}
                      />
                    </label>
                  ))}
                </div>
                <p>{t("assistant.sources")}</p>
                {report.sources.map((s) => (
                  <label key={s} className={row}>
                    <input
                      type="checkbox"
                      checked={p.sources.includes(s)}
                      onChange={(e) =>
                        setPolicy({
                          ...p,
                          sources: e.target.checked
                            ? [...p.sources, s]
                            : p.sources.filter((v) => v !== s),
                        })
                      }
                    />
                    {s}
                  </label>
                ))}
                <Button
                  disabled={!policy}
                  onClick={() =>
                    void perform(async () => {
                      const result = await api.configure({
                        ...scope,
                        policy: {
                          ...p,
                          language: locale.startsWith("zh") ? "zh" : "en",
                          sources: p.sources.filter((s) => report.sources.includes(s)),
                        },
                        confirm: true,
                      });
                      setPolicy(undefined);
                      return result;
                    })
                  }
                >
                  {t("assistant.confirm")}
                </Button>
                <Button variant="ghost" onClick={() => setPolicy(undefined)}>
                  {t("common.cancel")}
                </Button>
              </section>
            )}
            {tab === "goals" && (
              <>
                <div className={row}>
                  <input
                    className={field}
                    value={title}
                    maxLength={160}
                    placeholder={t("assistant.name")}
                    onChange={(e) => setTitle(e.target.value)}
                  />
                  <input
                    className={field}
                    maxLength={240}
                    value={criteria}
                    onChange={(e) => setCriteria(e.target.value)}
                    placeholder={t("assistant.criteria")}
                  />
                  <Button
                    disabled={!title.trim()}
                    onClick={() =>
                      void perform(async () => {
                        await rpc.goals.create({
                          workspaceId: bot.workspaceId,
                          title: title.trim(),
                          doneWhen: criteria.trim() ? [criteria.trim()] : [],
                        });
                        setTitle("");
                        setCriteria("");
                        return api.report(scope);
                      })
                    }
                  >
                    {t("assistant.create")}
                  </Button>
                </div>
                {report.goals.map((g) => (
                  <section className={panel} key={g.id}>
                    <strong>{g.title}</strong>
                    <p className={muted}>
                      {g.state} · {g.done}/{g.open + g.done} ·{" "}
                      {new Date(g.updatedAt).toLocaleString()}
                    </p>
                    {g.doneWhen.map((line, i) => (
                      <p key={i}>
                        {t("assistant.criteria")} · {line}
                      </p>
                    ))}
                    {g.tasks.map((task) => (
                      <label key={task.id} className={row}>
                        <input
                          type="checkbox"
                          disabled={g.state !== "active"}
                          checked={task.done}
                          onChange={(e) => {
                            const done = e.target.checked;
                            void perform(() =>
                              api.task({
                                ...scope,
                                goalId: g.id,
                                taskId: task.id,
                                revision: task.revision,
                                done,
                                confirm: true,
                              }),
                            );
                          }}
                        />
                        <span className={task.done ? "line-through" : ""}>{task.title}</span>{" "}
                        {task.dueAt && new Date(task.dueAt).toLocaleString()}
                      </label>
                    ))}
                    {!g.job && g.state === "active" && (
                      <form
                        className={row}
                        onSubmit={(e) => {
                          e.preventDefault();
                          const form = e.currentTarget,
                            data = new FormData(form);
                          const name = String(data.get("title") ?? "").trim(),
                            due = String(data.get("due") ?? "");
                          if (name)
                            void perform(async () => {
                              await rpc.goals.addTask({
                                workspaceId: bot.workspaceId,
                                goalId: g.id,
                                worker: "human",
                                title: name,
                                dueAt: due ? new Date(due).toISOString() : null,
                              });
                              form.reset();
                              return api.report(scope);
                            });
                        }}
                      >
                        <input
                          className={field}
                          required
                          name="title"
                          maxLength={240}
                          placeholder={t("assistant.addTask")}
                        />
                        <input aria-label={t("assistant.due")} type="datetime-local" name="due" />
                        <Button type="submit" variant="secondary" size="sm">
                          {t("assistant.addTask")}
                        </Button>
                      </form>
                    )}
                    {g.progress.map((line, i) => (
                      <p key={i} className="border-l-2 border-border pl-3">
                        {line}
                      </p>
                    ))}
                    <div className={row}>
                      {g.threadId && (
                        <Button size="sm" onClick={() => open(g.threadId!)}>
                          {t("assistant.open")}
                        </Button>
                      )}
                      {g.job ? (
                        <Button variant="secondary" size="sm" onClick={() => job(g.id)}>
                          {t("assistant.job")}
                        </Button>
                      ) : (
                        <>
                          {(["active", "paused", "completed"] as const)
                            .filter((s) => s !== g.state)
                            .map((state) => (
                              <Button
                                key={state}
                                size="sm"
                                variant="secondary"
                                onClick={() =>
                                  void perform(() =>
                                    api.goal({ ...scope, goalId: g.id, state, confirm: true }),
                                  )
                                }
                              >
                                {t(
                                  state === "active"
                                    ? "assistant.resume"
                                    : state === "paused"
                                      ? "assistant.pause"
                                      : "assistant.done",
                                )}
                              </Button>
                            ))}
                        </>
                      )}
                    </div>
                    {model && g.state === "active" && (
                      <>
                        <p className={muted}>
                          {t("assistant.target")} {model.endpoint}
                        </p>
                        <Button
                          size="sm"
                          disabled={!model.ready}
                          onClick={() =>
                            void perform(async () => {
                              const result = await api.advance({
                                ...scope,
                                goalId: g.id,
                                question: t("assistant.next"),
                                requestId: crypto.randomUUID(),
                                confirm: true,
                                modelRevision: model.revision,
                              });
                              if (alive.current) open(result.threadId);
                            })
                          }
                        >
                          {t("assistant.ask")} · {model.name}
                        </Button>
                      </>
                    )}
                  </section>
                ))}
              </>
            )}
            {tab === "notes" && (
              <>
                <section className={panel}>
                  <label>
                    {t("assistant.days")}
                    <input
                      className={field}
                      type="number"
                      value={days}
                      min={0}
                      max={3650}
                      onChange={(e) => setDays(Number(e.target.value))}
                    />
                  </label>
                  <select
                    className={field}
                    value={visibility}
                    onChange={(e) => setVisibility(e.target.value as Insight["scope"])}
                  >
                    {(["bot", "project", "account"] as const).map((k) => (
                      <option value={k} key={k}>
                        {t(`assistant.${k}`)}
                      </option>
                    ))}
                  </select>
                  {visibility === "project" && (
                    <select
                      className={field}
                      value={folder}
                      onChange={(e) => setFolder(e.target.value)}
                    >
                      <option value="" disabled>
                        {t("assistant.project")}
                      </option>
                      {bot.folders.map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.name}
                        </option>
                      ))}
                    </select>
                  )}
                  <input
                    className={field}
                    placeholder={t("assistant.key")}
                    maxLength={80}
                    value={topic}
                    onChange={(e) => setTopic(e.target.value)}
                  />
                  <textarea
                    className={field}
                    placeholder={t("assistant.text")}
                    maxLength={500}
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                  />
                  {old && (
                    <p>
                      {t("assistant.old")} · {old.text}
                    </p>
                  )}
                  <Button
                    disabled={!topic.trim() || !text.trim() || projectId === ""}
                    onClick={() =>
                      void perform(async () => {
                        const result = await api.learn({
                          ...scope,
                          action: "save",
                          scope: visibility,
                          key: topic,
                          text,
                          projectId,
                          days,
                          confirm: true,
                          ...replace(old),
                        });
                        setText("");
                        setTopic("");
                        return result;
                      })
                    }
                  >
                    {t(old ? "assistant.replace" : "assistant.save")}
                  </Button>
                </section>
                {report.insights.map((i) => {
                  const current = conflict(i.key, i.text, i.scope, i.projectId);
                  const pending = i.state === "proposed" || i.state === "conflict";
                  return (
                    <article className={panel} key={i.id}>
                      <strong>
                        {i.key} · {t(`assistant.${i.state}`)}
                      </strong>
                      <p>{i.text}</p>
                      <p className={muted}>
                        {t(`assistant.${i.scope}`)}{" "}
                        {bot.folders.find((f) => f.id === i.projectId)?.name} · {i.source} ·{" "}
                        {i.sourceId} · {Math.round(i.confidence * 100)}%
                      </p>
                      {i.source !== "manual" && (
                        <blockquote className="border-l-2 border-border pl-3">
                          {i.evidence}
                        </blockquote>
                      )}
                      <p className={muted}>
                        {t("assistant.usage")} {i.uses}{" "}
                        {i.lastUsed && new Date(i.lastUsed).toLocaleString()}{" "}
                        {i.expiresAt &&
                          t("assistant.expires") + " " + new Date(i.expiresAt).toLocaleDateString()}
                      </p>
                      {pending && current && (
                        <p>
                          {t("assistant.old")} · {current.text}
                        </p>
                      )}
                      {pending && (
                        <Button
                          size="sm"
                          onClick={() =>
                            void perform(() =>
                              api.learn({
                                ...scope,
                                id: i.id,
                                version: i.version,
                                action: current ? "replace" : "accept",
                                ...replace(current),
                                days,
                                confirm: true,
                              }),
                            )
                          }
                        >
                          {t(current ? "assistant.replace" : "assistant.accept")}
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          void perform(() =>
                            api.learn({
                              ...scope,
                              id: i.id,
                              version: i.version,
                              action: "forget",
                              confirm: true,
                            }),
                          )
                        }
                      >
                        {t("assistant.forget")}
                      </Button>
                    </article>
                  );
                })}
              </>
            )}
          </>
        )}
      </fieldset>
    </div>
  );
}
