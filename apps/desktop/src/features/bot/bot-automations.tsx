import { automationTemplate, planTemplate, type CoreRpcClient } from "@kipivo/client";
import { useTranslations } from "@kipivo/i18n/desktop";
import { BotEventScheduleSchema, type BotEventSchedule } from "@kipivo/protocol/domain";
import type {
  Bot,
  BotThread,
  BotRepeatDraft,
  BotAutomation,
  BotAutomationListItem,
  BotAutomationReceipt,
  BotAutomationInput,
  BotAutomationAction,
  BotAutomationReason,
} from "@kipivo/protocol/domain";
import { Alert, Badge, Button, CronEditor, Select } from "@kipivo/ui/web";
import { useEffect, useMemo, useState } from "react";
import { botField } from "./bot-settings";

type Props = {
  bot: Bot;
  rpc: CoreRpcClient;
  threads: BotThread[];
  threadId?: string;
  onRun: (id: string) => void;
};
const scope = (bot: Bot) => ({ workspaceId: bot.workspaceId, botId: bot.id });
function date(value: string, timeZone?: string) {
  return new Date(value).toLocaleString(undefined, { timeZone });
}
export function BotAutomationDraft({
  source,
  bot,
  rpc,
  threads,
  threadId,
  busy,
  save,
  cancel,
}: Pick<Props, "bot" | "rpc" | "threads" | "threadId"> & {
  source?: BotRepeatDraft;
  busy: boolean;
  save: (input: BotAutomationInput) => void;
  cancel: () => void;
}) {
  const t = useTranslations();
  const folders = bot.folders.filter(
    (p) => p.access === "write" && p.workspaceId === bot.workspaceId,
  );
  const canTask = folders.length > 0 && bot.environment !== "remote";
  const choices = threads.filter((thread) => !thread.archived);
  const [mode, setMode] = useState<"chat" | "task">(source || canTask ? "task" : "chat");
  const isChat = !source && mode === "chat";
  const [thread, setThread] = useState(
    source?.threadId ??
      choices.find((p) => p.threadId === threadId)?.threadId ??
      choices[0]?.threadId ??
      "",
  );
  const [folder, setFolder] = useState(source?.projectId ?? folders[0]?.id ?? "");
  const [name, setName] = useState("");
  const [prompt, setPrompt] = useState(source?.prompt ?? "");
  const [trigger, setTrigger] = useState<"timed" | BotEventSchedule["event"]>("timed");
  const [repository, setRepository] = useState("");
  const github = !isChat && trigger.startsWith("github_");
  const [instruction, setInstruction] = useState("");
  const [file, setFile] = useState("");
  const git = !isChat && folders.find((p) => p.id === folder)?.kind === "git";
  const effectiveTrigger = isChat ? "timed" : trigger;
  const eventSchedule =
    effectiveTrigger === "timed"
      ? undefined
      : BotEventScheduleSchema.safeParse({
          kind: "event",
          event: effectiveTrigger,
          ...(effectiveTrigger === "file_changed" ? { path: file } : {}),
          ...(github ? { repository } : {}),
        }).data;
  const [time, setTime] = useState(t("tools.example"));
  const [zone, setZone] = useState(Intl.DateTimeFormat().resolvedOptions().timeZone);
  const [runs, setRuns] = useState("3");
  const [failures, setFailures] = useState("1");
  const parsed = useMemo(() => automationTemplate(instruction, zone), [instruction, zone]);
  const schedule = useMemo(() => planTemplate(time, zone), [time, zone]);
  const [preview, setPreview] = useState<{ schedule: typeof schedule; nextAt?: string }>();
  useEffect(() => {
    if (!schedule || effectiveTrigger !== "timed") return;
    let live = true;
    const handle = setTimeout(() => {
      rpc.botPlans
        .preview({ schedule })
        .then(({ nextAt }) => {
          if (live) setPreview({ schedule, nextAt });
        })
        .catch(() => {
          if (live) setPreview({ schedule });
        });
    }, 250);
    return () => {
      live = false;
      clearTimeout(handle);
    };
  }, [rpc, schedule, effectiveTrigger]);
  const next = preview?.schedule === schedule ? preview?.nextAt : undefined;
  const selectedSchedule =
    effectiveTrigger === "timed" ? (next ? schedule : undefined) : eventSchedule;
  if (
    source &&
    (!folders.some((f) => f.id === folder) || !choices.some((c) => c.threadId === thread))
  )
    return <p>{t("bot.stale")}</p>;
  if (!choices.length) return <p>{t("tools.needChat")}</p>;
  if (!isChat && !canTask) return <p>{t("tools.need")}</p>;
  return (
    <form
      className="space-y-3 rounded-panel border border-border bg-card p-4 shadow-xs"
      onSubmit={(e) => {
        e.preventDefault();
        if (!instruction && selectedSchedule && name.trim() && prompt.trim() && !busy)
          save({
            ...scope(bot),
            mode: isChat ? "chat" : "task",
            name,
            prompt,
            ...(isChat ? {} : { projectId: folder }),
            threadId: thread,
            schedule: selectedSchedule,
            maxRuns: Number(runs),
            failureLimit: Number(failures),
          });
      }}
    >
      {!source && (
        <Select
          label={t("tools.mode")}
          size="sm"
          className="w-full"
          value={mode}
          onChange={(nextValue) => {
            const nextMode = nextValue === "task" ? "task" : "chat";
            setMode(nextMode);
            if (nextMode === "chat") setTrigger("timed");
          }}
          options={[
            { value: "chat", label: t("tools.modeChat") },
            ...(canTask ? [{ value: "task", label: t("tools.modeTask") }] : []),
          ]}
        />
      )}
      {!source && (
        <div className="space-y-2 rounded-md bg-muted/50 p-3">
          <label className="block">
            {t("tools.natural")}
            <textarea
              rows={2}
              className={botField}
              value={instruction}
              maxLength={7150}
              onChange={(e) => setInstruction(e.target.value)}
              placeholder={t("tools.naturalExample")}
            />
          </label>
          {instruction && (
            <p role="status" className="text-xs whitespace-pre-wrap">
              {parsed ? `${parsed.time} · ${zone} · ${parsed.prompt}` : t("tools.naturalInvalid")}
            </p>
          )}
          <Button
            size="sm"
            type="button"
            variant="secondary"
            disabled={busy || !parsed}
            onClick={() => {
              if (parsed) {
                setTrigger("timed");
                setTime(parsed.time);
                setName(parsed.name);
                setPrompt(parsed.prompt);
                setInstruction("");
              }
            }}
          >
            {t("tools.apply")}
          </Button>
        </div>
      )}
      <label className="block">
        {t("plans.name")}
        <input
          required
          maxLength={96}
          className={botField}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <Select
        label={t("tools.thread")}
        size="sm"
        disabled={!!source}
        className="w-full"
        value={thread}
        onChange={setThread}
        options={choices.map((p) => ({
          value: p.threadId,
          label: `${p.title} · ${p.threadId}`,
        }))}
      />
      {!isChat && (
        <Select
          label={t("tools.folder")}
          size="sm"
          className="w-full"
          disabled={!!source}
          value={folder}
          onChange={(nextValue) => {
            setFolder(nextValue);
            setTrigger("timed");
            setFile("");
          }}
          options={folders.map((p) => ({ value: p.id, label: p.rootPath }))}
        />
      )}
      <label className="block">
        {t("tools.task")}
        <textarea
          required
          rows={3}
          maxLength={7000}
          className={botField}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
        />
      </label>
      {!isChat && (
        <Select
          label={t("tools.trigger")}
          size="sm"
          className="w-full"
          value={trigger}
          onChange={(nextValue) => setTrigger(nextValue as typeof trigger)}
          options={[
            { value: "timed", label: t("tools.timed") },
            ...(git ? [{ value: "git_commit", label: t("tools.git_commit") }] : []),
            { value: "file_changed", label: t("tools.file_changed") },
            { value: "github_issue", label: t("tools.github_issue") },
            { value: "github_pr", label: t("tools.github_pr") },
            { value: "github_ci_failed", label: t("tools.github_ci_failed") },
            { value: "check_failed", label: t("tools.check_failed") },
          ]}
        />
      )}
      {github && (
        <label className="block">
          {t("tools.repository")}
          <input
            className={botField}
            maxLength={140}
            value={repository}
            placeholder="owner/repo"
            onChange={(e) => setRepository(e.target.value)}
            required
          />
        </label>
      )}
      {effectiveTrigger === "file_changed" && (
        <label className="block">
          {t("tools.file")}
          <input
            required
            className={botField}
            maxLength={512}
            value={file}
            placeholder="src/index.ts"
            onChange={(e) => setFile(e.target.value)}
          />
        </label>
      )}
      {effectiveTrigger !== "timed" ? (
        <p className="text-xs text-muted-foreground">
          {t(github ? "tools.githubHint" : "tools.eventHint")}{" "}
          {effectiveTrigger === "file_changed" &&
            t(file && !eventSchedule ? "tools.invalidFile" : "tools.eventFileHint")}
        </p>
      ) : (
        <CronEditor
          label={t("tools.time")}
          zoneLabel={t("tools.timezone")}
          value={time}
          onChange={setTime}
          zone={zone}
          onZoneChange={setZone}
          validate={(v) => !!planTemplate(v, zone)}
          presets={[t("settings.hourly"), t("settings.daily"), t("settings.weekdays")].map(
            (value) => ({ value, label: value }),
          )}
          preview={
            next
              ? `${t("plans.next")} · ${date(next, zone)}`
              : !schedule || preview?.schedule === schedule
                ? t("tools.invalid")
                : t("tools.busy")
          }
        />
      )}
      <div className="grid grid-cols-2 gap-3">
        <label>
          {t("tools.runs")}
          <input
            required
            type="number"
            min={1}
            max={100}
            className={botField}
            value={runs}
            onChange={(e) => setRuns(e.target.value)}
          />
        </label>
        <label>
          {t("tools.failures")}
          <input
            required
            type="number"
            min={1}
            max={5}
            className={botField}
            value={failures}
            onChange={(e) => setFailures(e.target.value)}
          />
        </label>
      </div>
      <Button
        type="submit"
        disabled={!!instruction || !selectedSchedule || busy || !name.trim() || !prompt.trim()}
      >
        {t("tools.save")}
      </Button>
      <Button type="button" variant="ghost" disabled={busy} onClick={cancel}>
        {t("tools.cancel")}
      </Button>
    </form>
  );
}

export function BotAutomationsPane(props: Props) {
  const { bot, rpc, onRun, threads } = props;
  const t = useTranslations();
  const api = rpc.botAutomations;
  const [items, setItems] = useState<BotAutomationListItem[]>([]);
  const [adding, setAdding] = useState(false);
  const [review, setReview] = useState<{ digest: string; action: "enable" | "remove" }>();
  const [history, setHistory] = useState<{ id: string; rows: BotAutomationReceipt[] }>();
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState(false);
  useEffect(() => {
    let live = true;
    api
      .list({ workspaceId: bot.workspaceId, botId: bot.id })
      .then((rows) => {
        if (live) setItems(rows);
      })
      .catch(() => {
        if (live) setError(true);
      })
      .finally(() => {
        if (live) setBusy(false);
      });
    return () => {
      live = false;
    };
  }, [api, bot.workspaceId, bot.id]);
  // A scheduled dispatch changes the version outside this pane. Keep the list fresh
  // without ever replacing a draft while the user is reviewing its digest.
  useEffect(() => {
    if (
      busy ||
      review ||
      error ||
      !items.some((row) => row.status === "enabled" || row.latestRun?.status === "dispatching")
    )
      return;
    let live = true;
    const timer = setTimeout(async () => {
      try {
        const current = await api.list({ workspaceId: bot.workspaceId, botId: bot.id });
        if (live) setItems(current);
      } catch {
        if (live) setError(true);
      }
    }, 10000);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [api, bot.workspaceId, bot.id, items, busy, review, error]);
  async function perform(operation?: () => Promise<void>) {
    setBusy(true);
    setReview(undefined);
    setError(false);
    try {
      await operation?.();
      setItems(await api.list(scope(bot)));
      setHistory(undefined);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  function act(item: BotAutomation, action: BotAutomationAction["action"]) {
    const { id, digest, version } = item;
    const confirm = action === "enable" || action === "remove";
    if (confirm && (review?.digest !== digest || review.action !== action)) {
      setReview({ digest, action });
      return;
    }
    void perform(async () => {
      // Pause applies to future dispatches even if a run just claimed a slot.
      // Enabling and removing always use the exact version shown for review.
      const currentVersion =
        action === "pause" ? (await api.get({ ...scope(bot), id })).version : version;
      await api.act({
        ...scope(bot),
        id,
        version: currentVersion,
        action,
        confirmDigest: confirm ? digest : undefined,
      });
    });
  }
  async function receipts(id: string, prior: BotAutomationReceipt[] = []) {
    setBusy(true);
    setError(false);
    setReview(undefined);
    try {
      const [rows, current] = await Promise.all([
        api.history({ ...scope(bot), id, before: prior.at(-1)?.id }),
        api.list(scope(bot)),
      ]);
      setItems(current);
      setHistory({ id, rows: [...prior, ...rows] });
      setMore(rows.length === 50);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  function reason(value: BotAutomationReason | null) {
    return value ? ` · ${t(value === "busy" ? "tools.busyRun" : `tools.${value}`)}` : "";
  }
  return (
    <div className="mx-auto w-full max-w-2xl space-y-4 overflow-auto p-6 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-auto font-semibold">{t("bot.automations")}</h2>
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => void perform()}>
          {t("tools.reload")}
        </Button>
        <Button
          size="sm"
          disabled={busy}
          onClick={() => {
            setReview(undefined);
            setAdding(!adding);
          }}
        >
          {t(adding ? "tools.cancel" : "tools.add")}
        </Button>
      </div>
      <p className="text-muted-foreground">{t("tools.how")}</p>
      {error && (
        <Alert tone="error" className="text-xs">
          {t("tools.error")}
        </Alert>
      )}
      {adding && (
        <BotAutomationDraft
          {...props}
          busy={busy}
          cancel={() => setAdding(false)}
          save={(input) =>
            void perform(async () => {
              await api.create(input);
              setAdding(false);
            })
          }
        />
      )}
      {items.map((item) => {
        const { schedule: s, id } = item;
        const timeZone = s.kind === "event" ? undefined : s.timeZone;
        const pending = review?.digest === item.digest ? review.action : undefined;
        const outcome =
          item.status === "exhausted" && item.mode === "chat" && item.maxRuns === 1
            ? item.latestRun
            : undefined;
        const editable = item.status === "draft" || item.status === "paused";
        const rows = history?.id === id ? history.rows : undefined;
        return (
          <section
            key={id}
            className="space-y-2 rounded-panel border border-border bg-card p-4 shadow-xs [overflow-wrap:anywhere]"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <strong>{item.name}</strong>
                <Badge tone={item.mode === "chat" ? "info" : "neutral"}>
                  {t(item.mode === "chat" ? "tools.modeChat" : "tools.modeTask")}
                </Badge>
              </div>
              <span className="text-xs text-muted-foreground">
                {t(`tools.${outcome?.status ?? item.status}`)}
                {reason(outcome ? outcome.reason : item.reason)}
              </span>
            </div>
            <p className="whitespace-pre-wrap">{item.prompt}</p>
            <div className="space-y-1 text-xs text-muted-foreground">
              <p>
                {t("tools.thread")} · {threads.find((p) => p.threadId === item.threadId)?.title} ·{" "}
                {item.threadId}
              </p>
              {item.environment && item.folder && (
                <p>
                  {t(`tools.${item.environment}`)} · {item.folder}
                </p>
              )}
              {item.delivery === "message" ? (
                <p>{t("tools.literal")}</p>
              ) : (
                <p>
                  {item.modelProfile} · {item.provider} / {item.modelId} {item.endpoint}
                </p>
              )}
              <p>
                {s.kind === "event" ? (
                  <>
                    {t(`tools.${s.event}`)} {s.event === "file_changed" && <code>{s.path}</code>}
                    {"repository" in s && (
                      <>
                        <code>{s.repository}</code> · {t("tools.githubHint")}
                      </>
                    )}
                  </>
                ) : (
                  <>
                    {s.kind === "interval" && item.mode === "chat" && item.maxRuns === 1
                      ? t(item.delivery === "message" ? "tools.once" : "tools.runOnce", {
                          minutes: s.intervalSeconds / 60,
                        })
                      : s.kind === "daily"
                        ? `${t(s.weekdaysOnly ? "tools.weekdays" : "tools.daily")} ${s.time}`
                        : `${t("tools.interval")} ${s.intervalSeconds}`}{" "}
                    · {s.timeZone}
                  </>
                )}
              </p>
              {item.status === "enabled" && (
                <p>
                  {t(s.kind === "event" ? "tools.nextCheck" : "plans.next")} ·{" "}
                  {date(item.nextAt, timeZone)}
                </p>
              )}
              <p>
                {t("tools.runs")} · {item.attempts}/{item.maxRuns} · {t("tools.failures")} ·{" "}
                {item.consecutiveFailures}/{item.failureLimit}
              </p>
            </div>
            {pending && (
              <p role="status" className="text-xs text-muted-foreground">
                {t(
                  item.delivery === "message"
                    ? "tools.literal"
                    : item.mode === "chat"
                      ? "tools.chatWarning"
                      : "tools.warning",
                )}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              {pending ? (
                <>
                  <Button size="sm" disabled={busy} onClick={() => act(item, pending)}>
                    {pending === "enable"
                      ? t("tools.enable")
                      : `${t("tools.confirm")} · ${t("tools.remove")}`}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setReview(undefined)}>
                    {t("tools.cancel")}
                  </Button>
                </>
              ) : (
                <>
                  {editable && (
                    <>
                      <Button size="sm" disabled={busy} onClick={() => act(item, "enable")}>
                        {t("tools.review")}
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={busy}
                        onClick={() => act(item, "refresh")}
                      >
                        {t("tools.refresh")}
                      </Button>
                    </>
                  )}
                  {item.status === "enabled" && (
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={busy}
                      onClick={() => act(item, "pause")}
                    >
                      {t("tools.pause")}
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={() => void receipts(id)}
                  >
                    {t("tools.history")}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={() => act(item, "remove")}
                  >
                    {t("tools.remove")}
                  </Button>
                </>
              )}
            </div>
            {rows && (
              <div className="border-t border-border pt-2 text-xs">
                {!rows.length && t("tools.noHistory")}
                {rows.map((r) => (
                  <div className="flex flex-wrap items-center gap-2 py-1" key={r.id}>
                    <span>
                      {date(r.scheduledFor, timeZone)} · {t(`tools.${r.status}`)}
                      {reason(r.reason)}
                      {r.trigger && (
                        <>
                          {" "}
                          · {t(`tools.${r.trigger.event}`)}{" "}
                          {r.trigger.event === "git_commit"
                            ? r.trigger.head.slice(0, 12)
                            : r.trigger.event === "file_changed"
                              ? `${r.trigger.path} · ${t(`tools.${r.trigger.change}`)}`
                              : r.trigger.event === "check_failed"
                                ? r.trigger.checkId
                                : `${r.trigger.repository} #${r.trigger.number}`}
                        </>
                      )}
                    </span>
                    {r.trigger?.event === "check_failed" && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          if (r.trigger?.event === "check_failed") onRun(r.trigger.sourceRunId);
                        }}
                      >
                        {t("tools.sourceRun")}
                      </Button>
                    )}
                    {r.runId && (
                      <Button size="sm" variant="secondary" onClick={() => onRun(r.runId!)}>
                        {t("tools.open")}
                      </Button>
                    )}
                  </div>
                ))}
                {more && (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => void receipts(id, rows)}
                  >
                    {t("tools.load")}
                  </Button>
                )}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}
