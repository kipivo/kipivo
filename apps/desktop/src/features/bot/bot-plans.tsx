import { planTemplate, type CoreRpcClient } from "@kipivo/client";
import { useLocale, useTranslations } from "@kipivo/i18n/desktop";
import type {
  Bot,
  BotPlan,
  BotPlanConfig,
  BotPlanReceipt,
  BotThread,
} from "@kipivo/protocol/domain";
import { Alert, Button, Dialog, Select } from "@kipivo/ui/web";
import { useEffect, useMemo, useState } from "react";
import { botField } from "./bot-settings";

type Props = {
  rpc: CoreRpcClient;
  bot: Bot;
  threadId?: string;
  projectId?: string;
  onThread: (id: string) => void;
  onRun: (id: string) => void;
  hasDraft?: boolean;
  onTask?: (prompt: string, projectId: string) => void;
};
type Goal = Awaited<ReturnType<CoreRpcClient["goals"]["list"]>>[number];
function scope(bot: Bot) {
  return { workspaceId: bot.workspaceId, botId: bot.id };
}
function useDate() {
  const { locale } = useLocale();
  return (timestamp: string, timeZone?: string) =>
    new Date(timestamp).toLocaleString(locale, {
      dateStyle: "short",
      timeStyle: "short",
      timeZone,
    });
}

function Reports(props: Props & { inbox: boolean }) {
  const { rpc, bot, threadId, inbox, onThread, onRun, onTask } = props;
  const api = useMemo(() => rpc.botPlans, [rpc]);
  const [replacement, setReplacement] = useState<{ prompt: string; projectId: string }>();
  const [records, setRecords] = useState<BotPlanReceipt[]>([]);
  const [error, setError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const t = useTranslations();
  const date = useDate();
  useEffect(() => {
    let live = true;
    async function load() {
      try {
        const results =
          !inbox && !threadId
            ? []
            : await api.reports({
                ...scope(bot),
                threadId: inbox ? undefined : threadId,
                unreadOnly: inbox,
              });
        if (!live) return;
        setRecords(results);
        setError(false);
      } catch {
        if (live) setError(true);
      }
    }
    void load();
    const timer = setInterval(() => void load(), 15_000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [bot, api, threadId, inbox, refresh]);
  async function read(record: BotPlanReceipt, runId?: string, approvalId?: string) {
    try {
      const fresh = await api.read({ ...scope(bot), receiptId: record.id });
      setRefresh((n) => n + 1);
      if (
        runId &&
        fresh.findings.some((f) => !f.resolved && f.runId === runId && f.approvalId === approvalId)
      )
        onRun(runId);
    } catch {
      setError(true);
    }
  }
  if (!records.length && !error) return null;
  return (
    <section className="space-y-2 py-2 text-sm">
      {replacement && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setReplacement(undefined);
          }}
          title={t("plans.task")}
          closeLabel={t("settings.close")}
          width="min(28rem,94vw)"
        >
          <p>{t("plans.replaceDraft")}</p>
          <div className="mt-4 flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setReplacement(undefined)}>
              {t("plans.cancel")}
            </Button>
            <Button
              disabled={!onTask}
              onClick={() => {
                onTask?.(replacement.prompt, replacement.projectId);
                setReplacement(undefined);
              }}
            >
              {t("plans.replace")}
            </Button>
          </div>
        </Dialog>
      )}
      {inbox && (
        <h3 className="font-semibold">
          {t("plans.unread")} · {records.length}
        </h3>
      )}
      {error && (
        <Alert tone="error" className="text-xs">
          {t("plans.error")}
        </Alert>
      )}
      {records
        .filter((r) => inbox || r.threadId === threadId)
        .map((r) => (
          <article
            key={r.id}
            className="space-y-2 rounded-panel border border-border bg-card p-3.5 shadow-xs"
          >
            <div className="flex flex-wrap items-center gap-2">
              <strong>
                {t("plans.report")} · {r.name}
              </strong>
              <span className="text-xs text-muted-foreground">
                {bot.folders.find((f) => f.id === r.projectId)?.name} ·{" "}
                {date(r.completedAt ?? r.startedAt)}
              </span>
            </div>
            {r.findings.map((f) => (
              <div
                key={f.kind + f.runId + (f.approvalId ?? f.checkId ?? "")}
                className="flex flex-wrap items-center gap-2"
              >
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={f.resolved}
                  onClick={() => void read(r, f.runId, f.approvalId)}
                >
                  {t(`plans.${f.kind}`)} · {f.runId.slice(0, 12)}
                  {f.resolved && " · " + t("plans.resolved")}
                </Button>
                {!inbox && !f.resolved && f.kind !== "approval" && (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={!onTask}
                    onClick={() => {
                      const prompt = `${t("plans.draft")} · ${t(`plans.${f.kind}`)} · ${f.runId}`;
                      if (props.hasDraft) setReplacement({ prompt, projectId: r.projectId });
                      else onTask?.(prompt, r.projectId);
                    }}
                  >
                    {t("plans.task")}
                  </Button>
                )}
              </div>
            ))}
            {inbox && (
              <Button size="sm" variant="ghost" onClick={() => onThread(r.threadId)}>
                {t("plans.open")}
              </Button>
            )}
            {!r.readAt && (
              <Button size="sm" variant="ghost" onClick={() => void read(r)}>
                {t("plans.read")}
              </Button>
            )}
          </article>
        ))}
    </section>
  );
}
export function BotReports(props: Props) {
  return <Reports {...props} inbox={false} />;
}

function PlanForm({
  rpc,
  bot,
  threadId,
  projectId,
  plan,
  threads,
  goals,
  onClose,
}: { plan?: BotPlan; threads: BotThread[]; goals: Goal[]; onClose: () => void } & Props) {
  const t = useTranslations();
  const date = useDate();
  const [draft, setDraft] = useState<BotPlanConfig>(
    () =>
      plan ?? {
        ...scope(bot),
        name: t("plans.defaultName"),
        projectId: projectId ?? bot.folders[0]?.id ?? "",
        threadId: threadId ?? threads[0]?.threadId ?? "",
        goalId: null,
        schedule: {
          kind: "daily",
          time: "09:00",
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        },
        notify: false,
        quietHours: null,
      },
  );
  const [template, setTemplate] = useState("");
  const [next, setNext] = useState<string>();
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [permission, setPermission] = useState(
    () => typeof Notification !== "undefined" && Notification.permission === "granted",
  );
  const { schedule, quietHours } = draft;
  const { timeZone } = schedule;
  const suggestion = useMemo(
    () => (template.trim() ? planTemplate(template, timeZone) : undefined),
    [template, timeZone],
  );
  const changed = plan && (plan.projectId !== draft.projectId || plan.threadId !== draft.threadId);
  useEffect(() => {
    let live = true;
    setNext(undefined);
    const timer = setTimeout(() => {
      void rpc.botPlans.preview({ schedule }).then(
        (r) => {
          if (live) setNext(r.nextAt);
        },
        () => {
          if (live) setNext("");
        },
      );
    }, 180);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [schedule, rpc]);
  function patch(values: Partial<BotPlanConfig>) {
    if (values.schedule) setNext(undefined);
    setDraft((before) => ({ ...before, ...values }));
  }
  async function save() {
    if (!next || template.trim()) return;
    setBusy(true);
    try {
      if (plan)
        await rpc.botPlans.update({
          ...draft,
          id: plan.id,
          version: plan.version,
          confirmTarget: !!changed,
        });
      else await rpc.botPlans.create(draft);
      onClose();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      className="space-y-3 rounded-lg border border-border p-4"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <label className="block">
        {t("plans.name")}
        <input
          required
          className={botField}
          maxLength={96}
          value={draft.name}
          onChange={(e) => patch({ name: e.target.value })}
        />
      </label>
      <div className="grid gap-3 sm:grid-cols-2">
        <Select
          label={t("plans.project")}
          size="sm"
          required
          className="w-full"
          value={draft.projectId}
          onChange={(nextValue) => patch({ projectId: nextValue })}
          options={[
            { value: "", label: t("plans.project"), disabled: true },
            ...bot.folders.map((f) => ({
              value: f.id,
              label: `${f.name} · ${f.rootPath}`,
            })),
          ]}
        />
        <Select
          label={t("plans.thread")}
          size="sm"
          required
          className="w-full"
          value={draft.threadId}
          onChange={(nextValue) => patch({ threadId: nextValue })}
          options={[
            { value: "", label: t("plans.thread"), disabled: true },
            ...threads.map((f) => ({ value: f.threadId, label: f.title })),
          ]}
        />
      </div>
      {changed && (
        <label className="block" key={draft.projectId + draft.threadId}>
          <input type="checkbox" required /> {t("plans.retarget")}
        </label>
      )}
      {(goals.length > 0 || draft.goalId) && (
        <Select
          label={t("plans.goal")}
          size="sm"
          className="w-full"
          value={draft.goalId ?? ""}
          onChange={(nextValue) => patch({ goalId: nextValue || null })}
          options={[
            { value: "", label: t("plans.noGoal") },
            ...goals.map((g) => ({
              value: g.goalId,
              label: g.title,
              disabled: g.state !== "active",
            })),
          ]}
        />
      )}
      <div className="flex items-end gap-2">
        <label className="min-w-0 flex-1">
          {t("plans.suggest")}
          <input
            className={botField}
            maxLength={120}
            placeholder={t("plans.sample")}
            value={template}
            onChange={(e) => setTemplate(e.target.value)}
          />
        </label>
        <Button
          type="button"
          variant="secondary"
          disabled={!suggestion}
          onClick={() => {
            if (suggestion) {
              patch({ schedule: suggestion });
              setTemplate("");
            }
          }}
        >
          {t("plans.apply")}
        </Button>
      </div>
      {template.trim() && (
        <p role="status" className="text-xs text-muted-foreground">
          {suggestion
            ? [
                suggestion.kind === "interval"
                  ? t("plans.everyMinutes", { count: suggestion.intervalSeconds / 60 })
                  : t(suggestion.weekdaysOnly ? "plans.weekdays" : "plans.daily") +
                    " " +
                    suggestion.time,
                suggestion.timeZone,
              ].join(" · ")
            : t("plans.unrecognized")}
        </p>
      )}
      <div className="grid grid-cols-2 items-end gap-2">
        <Select
          size="sm"
          className="w-full"
          aria-label={t("plans.title")}
          value={schedule.kind === "daily" && schedule.weekdaysOnly ? "weekdays" : schedule.kind}
          onChange={(nextValue) =>
            patch({
              schedule:
                nextValue !== "interval"
                  ? {
                      kind: "daily",
                      time: schedule.kind === "daily" ? schedule.time : "09:00",
                      timeZone,
                      weekdaysOnly: nextValue === "weekdays",
                    }
                  : { kind: "interval", intervalSeconds: 3600, timeZone },
            })
          }
          options={[
            { value: "daily", label: t("plans.daily") },
            { value: "weekdays", label: t("plans.weekdays") },
            { value: "interval", label: t("plans.interval") },
          ]}
        />
        {schedule.kind === "daily" ? (
          <input
            className={botField}
            required
            type="time"
            aria-label={t("plans.daily")}
            value={schedule.time}
            onChange={(e) => patch({ schedule: { ...schedule, time: e.target.value } })}
          />
        ) : (
          <input
            className={botField}
            required
            type="number"
            min={1}
            max={44640}
            step="any"
            aria-label={t("plans.interval")}
            value={schedule.intervalSeconds / 60 || ""}
            onChange={(e) =>
              patch({
                schedule: { ...schedule, intervalSeconds: Math.round(Number(e.target.value) * 60) },
              })
            }
          />
        )}
      </div>
      <label className="block">
        {t("plans.zone")}
        <input
          className={botField}
          list="bot-zones"
          required
          value={timeZone}
          onChange={(e) => patch({ schedule: { ...schedule, timeZone: e.target.value } })}
        />
      </label>
      <datalist id="bot-zones">
        {Intl.supportedValuesOf("timeZone").map((z) => (
          <option key={z} value={z} />
        ))}
      </datalist>
      <p className="text-muted-foreground">
        {next === ""
          ? t("plans.invalid")
          : next
            ? `${t("plans.next")} · ${date(next, timeZone)}`
            : "…"}
      </p>
      <label className="block">
        <input
          type="checkbox"
          checked={draft.notify}
          onChange={(e) => {
            patch({ notify: e.target.checked });
            if (e.target.checked && typeof Notification !== "undefined")
              void Notification.requestPermission()
                .then((p) => setPermission(p === "granted"))
                .catch(() => setPermission(false));
          }}
        />{" "}
        {t("plans.notify")}
      </label>
      {draft.notify && !permission && (
        <p className="text-muted-foreground">{t("plans.unavailable")}</p>
      )}
      <label className="block">
        <input
          type="checkbox"
          checked={!!quietHours}
          onChange={(e) =>
            patch({ quietHours: e.target.checked ? { start: "22:00", end: "08:00" } : null })
          }
        />{" "}
        {t("plans.quiet")}
      </label>
      {quietHours && (
        <div className="grid grid-cols-2 gap-2">
          {(["start", "end"] as const).map((key) => (
            <input
              className={botField}
              type="time"
              key={key}
              required
              aria-label={t("plans.quiet")}
              value={quietHours[key]}
              onChange={(e) => patch({ quietHours: { ...quietHours, [key]: e.target.value } })}
            />
          ))}
        </div>
      )}
      {error && <p role="alert">{t("plans.error")}</p>}
      <div className="flex gap-2">
        <Button type="submit" disabled={busy || !next || !!template.trim()}>
          {t("plans.save")}
        </Button>
        <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
          {t("plans.cancel")}
        </Button>
      </div>
    </form>
  );
}

export function BotPlansPane(props: Props) {
  const { rpc, bot } = props;
  const t = useTranslations();
  const date = useDate();
  const [plans, setPlans] = useState<BotPlan[]>([]);
  const [threads, setThreads] = useState<BotThread[]>([]);
  const [goals, setGoals] = useState<Goal[]>([]);
  const [editor, setEditor] = useState<BotPlan | "create">();
  const [history, setHistory] = useState<{ id: string; items: BotPlanReceipt[]; more: boolean }>();
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState(false);
  const api = useMemo(() => rpc.botPlans, [rpc]);
  useEffect(() => {
    let live = true;
    const target = scope(bot);
    async function load() {
      try {
        const [p, h, g] = await Promise.all([
          api.list(target),
          rpc.bots.threads(target),
          rpc.goals.list({ workspaceId: bot.workspaceId }),
        ]);
        if (live) {
          setPlans(p);
          setThreads(h);
          setGoals(g);
        }
      } catch {
        if (live) setError(true);
      }
    }
    void load();
    const timer = setInterval(() => void load(), 30_000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [bot, rpc, api, refresh]);
  const ready = !!bot.folders.length && !!threads.length;
  async function action(
    plan: BotPlan,
    kind: "history" | "older" | "run" | "pause" | "resume" | "remove",
  ) {
    if (kind === "remove" && !window.confirm(t("plans.confirm"))) return;
    setError(false);
    setBusy(true);
    const target = { ...scope(bot), id: plan.id, version: plan.version };
    try {
      if (kind === "run") await api.run({ ...target, requestId: crypto.randomUUID() });
      if (kind === "run" || kind === "history" || kind === "older") {
        const previous = kind === "older" ? (history?.items ?? []) : [];
        const items = await api.history({ ...target, before: previous.at(-1)?.id });
        setHistory({ id: plan.id, items: [...previous, ...items], more: items.length === 50 });
      } else {
        await api[kind](target);
        setHistory(undefined);
      }
      setRefresh((n) => n + 1);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="mx-auto w-full max-w-2xl space-y-4 overflow-auto p-6 text-sm">
      <h2 className="text-lg font-semibold">{t("plans.title")}</h2>
      <p className="text-muted-foreground">{t("plans.intro")}</p>
      <Reports {...props} key={refresh} inbox />
      {error && <p role="alert">{t("plans.error")}</p>}
      {!ready && <p>{t("plans.required")}</p>}
      {!editor && (
        <Button disabled={!ready || busy} onClick={() => setEditor("create")}>
          {t("plans.create")}
        </Button>
      )}
      {editor && (
        <PlanForm
          {...props}
          plan={editor === "create" ? undefined : editor}
          threads={threads}
          goals={goals}
          onClose={() => {
            setEditor(undefined);
            setRefresh((n) => n + 1);
          }}
        />
      )}
      {plans.map((plan) => {
        const { schedule, paused } = plan;
        return (
          <article key={plan.id} className="space-y-2 rounded-lg border border-border p-4">
            <div className="flex flex-wrap justify-between gap-2">
              <strong>{plan.name}</strong>
              <span>
                {paused
                  ? t(`plans.${paused}`)
                  : `${t("plans.next")} · ${date(plan.nextAt, schedule.timeZone)}`}
              </span>
            </div>
            <p className="text-muted-foreground">
              {bot.folders.find((f) => f.id === plan.projectId)?.name ?? t("plans.folder_missing")}{" "}
              →{" "}
              {threads.find((h) => h.threadId === plan.threadId)?.title ??
                t("plans.thread_missing")}
            </p>
            <p>
              {schedule.kind === "daily"
                ? `${t(schedule.weekdaysOnly ? "plans.weekdays" : "plans.daily")} ${schedule.time}`
                : `${t("plans.interval")} ${schedule.intervalSeconds / 60}`}{" "}
              · {schedule.timeZone}
            </p>
            <div className="flex flex-wrap items-center gap-1">
              {(["run", paused ? "resume" : "pause", "history"] as const).map((k) => (
                <Button
                  key={k}
                  size="sm"
                  disabled={busy || (!!paused && k === "run")}
                  variant="secondary"
                  onClick={() => void action(plan, k)}
                >
                  {t(`plans.${k}`)}
                </Button>
              ))}
              <Button
                variant="ghost"
                size="sm"
                disabled={busy || !!editor || !ready}
                onClick={() => setEditor(plan)}
              >
                {t("plans.edit")}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={busy || !!editor}
                onClick={() => void action(plan, "remove")}
              >
                {t("plans.remove")}
              </Button>
            </div>
            {history?.id === plan.id && (
              <div className="space-y-1 text-xs">
                {!history.items.length && <p>{t("plans.empty")}</p>}
                {history.items.map((r) => (
                  <p key={r.id}>
                    {t("plans.scheduled")} {date(r.scheduledFor, schedule.timeZone)} ·{" "}
                    {t("plans.started")} {date(r.startedAt, schedule.timeZone)} ·{" "}
                    {t(`plans.${r.status === "quiet" ? "quietResult" : r.status}`)}
                    {r.reason && r.status !== "quiet" && " · " + t(`plans.${r.reason}`)}
                  </p>
                ))}
                {history.more && (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => void action(plan, "older")}
                  >
                    {t("plans.older")}
                  </Button>
                )}
              </div>
            )}
          </article>
        );
      })}
    </section>
  );
}
