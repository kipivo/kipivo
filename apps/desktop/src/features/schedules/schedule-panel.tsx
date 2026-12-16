import { useEffect, useState } from "react";
import { isMyGo } from "mygo-runtime";
import { SettingsCard, SettingsSection, uiButton, uiField } from "@kipivo/ui";
import { ChevronDown } from "@kipivo/ui/icons";
import { formatAppError } from "../../lib/app-error";
import { TaskInbox } from "./task-inbox";
import {
  Automations,
  events,
  type Info,
  Schedules,
  type Schedule,
  type ScheduleOccurrence,
} from "../../mygo.gen";
const HISTORY_LIMIT = 5;
const DEFAULT_PROVIDER_ID = "fixture";
const DEFAULT_MODEL_ID = "fixture-text";
const occurrenceLabels: Record<ScheduleOccurrence["status"], string> = {
  pending: "等待执行",
  running: "执行中",
  completed: "已完成",
  blocked: "已拦截",
  failed: "执行失败",
  skipped: "已跳过",
  cancelled: "已取消",
};

const ghostButton =
  "rounded-md px-2 py-1 text-[11px] font-medium text-secondary transition-colors hover:bg-hover hover:text-ink disabled:opacity-40";

function occurrenceBadgeClass(status: ScheduleOccurrence["status"]) {
  if (status === "completed") {
    return "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300";
  }
  if (status === "running") {
    return "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300";
  }
  if (status === "failed" || status === "blocked") {
    return "border-accent/30 bg-accent/10 text-accent";
  }
  return "border-line bg-canvas text-secondary";
}

export function SchedulePanel({
  selectedBotId,
  selectedProviderId,
  modelId,
  openResult,
  focusId,
}: {
  selectedBotId: string;
  selectedProviderId: string;
  modelId: string;
  openResult: (id: string, message: string) => Promise<boolean>;
  focusId: string;
}) {
  const [catalog, setCatalog] = useState<{ bot: string; items: Info[] }>();
  const skills = catalog?.bot === selectedBotId ? catalog.items : [];
  const [choice, setChoice] = useState<{ bot: string; name: string }>();
  const skill = skills.find((s) => choice?.bot === selectedBotId && s.name === choice?.name);
  useEffect(() => {
    let live = true;

    void Automations.listSkills(selectedBotId).then(
      (rows) => {
        if (live) setCatalog({ bot: selectedBotId, items: (rows ?? []).filter((s) => s.enabled) });
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [selectedBotId]);
  async function runNow(id: string) {
    setBusy(true);
    setErrorMessage(null);
    try {
      await Schedules.runNow(id);
      setRefreshKey((n) => n + 1);
    } catch (e) {
      setErrorMessage(formatAppError(e, "无法立即运行，请检查任务状态。"));
    } finally {
      setBusy(false);
    }
  }
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [zone, setZone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
  const [refreshKey, setRefreshKey] = useState(0);
  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [occurrencesBySched, setOccurrencesBySched] = useState<
    Record<string, ScheduleOccurrence[]>
  >({});
  const [schedName, setSchedName] = useState("");
  const [schedCron, setSchedCron] = useState("0 9 * * *");
  const [schedPrompt, setSchedPrompt] = useState("");
  const [schedMissedPolicy, setSchedMissedPolicy] = useState<"skip" | "run_once">("skip");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  useEffect(() => {
    let active = true;
    let inFlight = false;
    let queued = false;
    async function refresh() {
      if (inFlight) {
        queued = true;
        return;
      }
      inFlight = true;
      try {
        const list = (await Schedules.listSchedules()) ?? [];
        const history = await Promise.all(
          list.map(
            async (s) =>
              [
                s.id,
                (await Schedules.listOccurrences(s.id, focusId ? 100 : HISTORY_LIMIT)) ?? [],
              ] as const,
          ),
        );
        if (!active) return;
        setSchedules(list);
        setOccurrencesBySched(Object.fromEntries(history));
        setErrorMessage(null);
      } catch {
        if (active) setErrorMessage("无法刷新定时任务，请稍后重试");
      } finally {
        inFlight = false;
        if (active && queued) {
          queued = false;
          void refresh();
        }
      }
    }
    void refresh();
    const offSchedule = isMyGo() ? events.scheduleChanged.on(() => void refresh()) : undefined;
    const offRun = isMyGo()
      ? events.chatRunEvent.on((ev) => {
          if (
            ev.kind === "run.completed" ||
            ev.kind === "run.failed" ||
            ev.kind === "run.cancelled"
          ) {
            void refresh();
          }
        })
      : undefined;
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => {
      active = false;
      offSchedule?.();
      offRun?.();
      window.removeEventListener("focus", onFocus);
    };
  }, [refreshKey, focusId]);

  async function handleCancelOccurrence(occ: ScheduleOccurrence) {
    if (!occ.runId || occ.status !== "running") return;
    setBusy(true);
    setErrorMessage(null);
    try {
      await Schedules.cancelOccurrenceRun(occ.id, occ.runId);
      const rows = await Schedules.listOccurrences(occ.scheduleId, HISTORY_LIMIT);
      setOccurrencesBySched((prev) => ({ ...prev, [occ.scheduleId]: rows ?? [] }));
    } catch {
      setErrorMessage("无法取消，任务可能已结束，请检查最近记录。");
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateSchedule() {
    if (!schedName.trim() || !schedCron.trim() || !schedPrompt.trim()) return;
    setBusy(true);
    setErrorMessage(null);
    try {
      const created = await Schedules.createSchedule({
        botId: selectedBotId || undefined,
        name: schedName.trim(),
        cronExpr: schedCron.trim(),
        timezone: zone,
        prompt:
          (skill ? (skill.template ? "/" : "/skill:") + skill.name + " " : "") + schedPrompt.trim(),
        providerId: selectedProviderId,
        modelId: selectedProviderId === DEFAULT_PROVIDER_ID ? DEFAULT_MODEL_ID : modelId.trim(),
        missedPolicy: schedMissedPolicy,
      });
      setSchedules((prev) => [created, ...prev]);
      setChoice(undefined);
      setSchedName("");
      setSchedPrompt("");
    } catch (error) {
      setErrorMessage(formatAppError(error, "创建定时任务失败"));
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleSchedule(id: string, enabled: boolean) {
    setBusy(true);
    setErrorMessage(null);
    try {
      const updated = await Schedules.setScheduleEnabled(id, enabled);
      setSchedules((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
    } catch (error) {
      setErrorMessage(formatAppError(error, "更新定时任务失败"));
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteSchedule(id: string) {
    if (!window.confirm("删除定时任务及执行记录？")) return;
    setBusy(true);
    setErrorMessage(null);
    try {
      await Schedules.deleteSchedule(id);
      setSchedules((prev) => prev.filter((s) => s.id !== id));
    } catch (error) {
      setErrorMessage(formatAppError(error, "删除定时任务失败"));
    } finally {
      setBusy(false);
    }
  }

  async function retry(occ: ScheduleOccurrence) {
    if (!window.confirm("使用当前任务设置重试这次未启动的任务？")) return;
    setBusy(true);
    try {
      await Schedules.retryOccurrence(occ.scheduleId, occ.id);
      setRefreshKey((n) => n + 1);
    } catch {
      setErrorMessage("该记录无法重试，请检查任务状态。");
    } finally {
      setBusy(false);
    }
  }
  async function toggle(value: boolean) {
    try {
      const ok = await Schedules.setNotifications(value);
      setEnabled(ok);
      if (value && !ok) setErrorMessage("系统通知不可用，请在此查看执行记录。");
    } catch {
      setErrorMessage("系统通知设置失败");
    }
  }
  useEffect(() => {
    void Schedules.notificationsEnabled().then(setEnabled, () => {});
  }, []);
  return (
    <div className="space-y-5 text-xs">
      <TaskInbox
        key={focusId}
        focus={focusId}
        labels={occurrenceLabels}
        refreshKey={refreshKey}
        openResult={openResult}
      />
      {errorMessage && (
        <p role="alert" className="rounded-xl bg-hover px-3.5 py-2.5 text-xs text-accent">
          {errorMessage}
        </p>
      )}

      <SettingsSection title="通知与时区">
        <SettingsCard>
          <label className="flex cursor-pointer items-center justify-between gap-3 px-4 py-3">
            <span className="font-medium text-ink">任务结束时发送系统通知</span>
            <input
              type="checkbox"
              className="accent-accent"
              checked={enabled}
              onChange={(e) => void toggle(e.target.checked)}
            />
          </label>
          <label className="flex items-center justify-between gap-3 px-4 py-3">
            <span className="shrink-0 font-medium text-ink">时区</span>
            <input
              className={uiField + " max-w-52"}
              value={zone}
              onChange={(e) => setZone(e.target.value)}
            />
          </label>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="新建定时任务">
        <SettingsCard>
          <div className="space-y-2.5 px-4 py-3">
            <p className="text-[11px] leading-relaxed text-secondary">
              应用运行时按时区去重执行，独立于交互授权。
            </p>
            <div className="grid gap-2">
              {skills.length > 0 && (
                <select
                  className={uiField}
                  aria-label="定时技能"
                  value={skill?.name ?? ""}
                  onChange={(e) => setChoice({ bot: selectedBotId, name: e.target.value })}
                >
                  <option value="">不指定技能或模板</option>
                  {skills.map((s) => (
                    <option key={s.name} value={s.name}>
                      /{s.name} {s.template ? "· 模板" : ""}
                    </option>
                  ))}
                </select>
              )}
              <input
                type="text"
                value={schedName}
                onChange={(event) => setSchedName(event.target.value)}
                placeholder="任务名称（如 每日简报）"
                aria-label="定时任务名称"
                className={uiField}
              />
              <div className="flex gap-2">
                <input
                  type="text"
                  value={schedCron}
                  onChange={(event) => setSchedCron(event.target.value)}
                  placeholder="Cron（如 0 9 * * *）"
                  aria-label="Cron 表达式"
                  className={uiField + " min-w-0 flex-1 font-mono"}
                />
                <select
                  aria-label="错过窗口策略"
                  value={schedMissedPolicy}
                  onChange={(event) =>
                    setSchedMissedPolicy(event.target.value as "skip" | "run_once")
                  }
                  className={uiField}
                >
                  <option value="skip">错过跳过</option>
                  <option value="run_once">错过补跑一次</option>
                </select>
              </div>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={schedPrompt}
                  onChange={(event) => setSchedPrompt(event.target.value)}
                  placeholder="到期执行提示词…"
                  aria-label="定时任务提示词"
                  className={uiField + " min-w-0 flex-1"}
                />
                <button
                  type="button"
                  disabled={busy || !schedName.trim() || !schedCron.trim() || !schedPrompt.trim()}
                  onClick={() => void handleCreateSchedule()}
                  className={uiButton.primary + " shrink-0"}
                >
                  创建
                </button>
              </div>
            </div>
          </div>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="本地定时任务">
        {schedules.length > 0 ? (
          <SettingsCard>
            <ul className="divide-y divide-line">
              {schedules.map((s) => {
                const occs = occurrencesBySched[s.id] ?? [];
                const isOpen = expanded[s.id] ?? occs.some((o) => o.id === focusId);
                return (
                  <li key={s.id} className="space-y-2 px-4 py-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="truncate font-medium text-ink">{s.name}</span>
                          <span className="font-mono text-[11px] text-secondary">
                            {s.cronExpr} ({s.timezone})
                          </span>
                        </div>
                        {s.enabled && s.nextRunAt && (
                          <p className="mt-0.5 text-[11px] text-secondary tabular-nums">
                            下次执行 · {new Date(s.nextRunAt).toLocaleString()}
                          </p>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        {s.enabled && (
                          <button
                            type="button"
                            className={uiButton.secondary}
                            disabled={busy}
                            onClick={() => void runNow(s.id)}
                          >
                            立即运行
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleToggleSchedule(s.id, !s.enabled)}
                          className={ghostButton}
                        >
                          {s.enabled ? "暂停" : "启用"}
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleDeleteSchedule(s.id)}
                          className={uiButton.danger}
                        >
                          删除
                        </button>
                      </div>
                    </div>
                    {occs.length > 0 && (
                      <div>
                        <button
                          type="button"
                          aria-expanded={isOpen}
                          className="flex items-center gap-1.5 rounded-md py-1 text-[11px] font-medium text-secondary transition-colors hover:text-ink"
                          onClick={() => setExpanded((prev) => ({ ...prev, [s.id]: !isOpen }))}
                        >
                          <ChevronDown
                            size={13}
                            className={`transition-transform ${isOpen ? "rotate-180" : ""}`}
                          />
                          <span>最近记录 · {occurrenceLabels[occs[0]!.status]}</span>
                        </button>
                        {isOpen && (
                          <ul className="mt-1.5 divide-y divide-line rounded-lg border border-line bg-canvas px-3">
                            {occs.map((occ) => (
                              <li
                                key={occ.id}
                                data-focus={occ.id === focusId}
                                className="flex flex-wrap items-center justify-between gap-2 py-2 text-[11px] text-secondary data-[focus=true]:text-accent"
                              >
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="tabular-nums">
                                    {new Date(occ.scheduledFor).toLocaleString()}
                                  </span>
                                  <span
                                    className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${occurrenceBadgeClass(occ.status)}`}
                                  >
                                    {occurrenceLabels[occ.status]}
                                  </span>
                                  {occ.reason && <span>（{occ.reason}）</span>}
                                  {occ.retryOf && <span title={occ.retryOf}>手动重试</span>}
                                  {occ.retried && <span>已重试</span>}
                                  {occ.errorCode && (
                                    <span className="font-mono">{occ.errorCode}</span>
                                  )}
                                </div>
                                <div className="flex items-center gap-1.5">
                                  {s.enabled &&
                                    occ.status === "failed" &&
                                    !occ.retried &&
                                    !occ.runId &&
                                    ["conversation_prepare_failed", "start_failed"].includes(
                                      occ.reason ?? "",
                                    ) && (
                                      <button
                                        type="button"
                                        className={uiButton.secondary}
                                        disabled={busy}
                                        onClick={() => void retry(occ)}
                                      >
                                        重试本次
                                      </button>
                                    )}
                                  {occ.status === "running" && occ.runId && (
                                    <button
                                      type="button"
                                      disabled={busy}
                                      className={uiButton.danger}
                                      onClick={() => void handleCancelOccurrence(occ)}
                                    >
                                      取消本次执行
                                    </button>
                                  )}
                                </div>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </SettingsCard>
        ) : (
          <p className="rounded-xl border border-line bg-canvas px-4 py-4 text-center text-secondary">
            暂无定时任务。
          </p>
        )}
      </SettingsSection>
    </div>
  );
}
