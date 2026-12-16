import { useEffect, useState } from "react";
import { formatAppError } from "../../lib/app-error";
import { TaskInbox } from "./task-inbox";
import {
  Automations,
  type Info,
  Schedules,
  type Schedule,
  type ScheduleOccurrence,
} from "../../mygo.gen";
const HISTORY_LIMIT = 5;
const POLL_MS = 3000;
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
  useEffect(() => {
    let active = true;
    let timer: number | undefined;
    async function refresh() {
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
      } catch {
        if (active) setErrorMessage("无法刷新定时任务，请稍后重试");
      } finally {
        if (active) timer = window.setTimeout(refresh, POLL_MS);
      }
    }
    void refresh();
    return () => {
      active = false;
      window.clearTimeout(timer);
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
    <>
      <TaskInbox
        key={focusId}
        focus={focusId}
        labels={occurrenceLabels}
        refreshKey={refreshKey}
        openResult={openResult}
      />
      {errorMessage && (
        <p role="alert" className="text-xs text-accent">
          {errorMessage}
        </p>
      )}
      <label className="flex gap-2 text-xs">
        <input type="checkbox" checked={enabled} onChange={(e) => void toggle(e.target.checked)} />
        任务结束时发送系统通知
      </label>
      <label className="mt-3 flex gap-2 text-xs">
        时区
        <input
          className="rounded border border-line px-2"
          value={zone}
          onChange={(e) => setZone(e.target.value)}
        />
      </label>
      <div className="mt-3 space-y-2 rounded-xl border border-line bg-hover p-3 text-xs">
        <div className="text-[11px] font-medium text-secondary">
          本地定时任务（应用运行时按时区去重执行，独立于交互授权）
        </div>
        <div className="grid gap-1.5">
          {skills.length > 0 && (
            <select
              className="rounded-lg border border-line bg-canvas px-2 py-1"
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
            className="rounded-lg border border-line bg-canvas px-2 py-1 text-xs text-ink outline-none focus:border-accent"
          />
          <div className="flex gap-2">
            <input
              type="text"
              value={schedCron}
              onChange={(event) => setSchedCron(event.target.value)}
              placeholder="Cron（如 0 9 * * *）"
              aria-label="Cron 表达式"
              className="min-w-0 flex-1 rounded-lg border border-line bg-canvas px-2 py-1 text-xs text-ink outline-none focus:border-accent"
            />
            <select
              aria-label="错过窗口策略"
              value={schedMissedPolicy}
              onChange={(event) => setSchedMissedPolicy(event.target.value as "skip" | "run_once")}
              className="rounded-lg border border-line bg-canvas px-2 py-1 text-xs text-ink outline-none focus:border-accent"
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
              className="min-w-0 flex-1 rounded-lg border border-line bg-canvas px-2 py-1 text-xs text-ink outline-none focus:border-accent"
            />
            <button
              type="button"
              disabled={busy || !schedName.trim() || !schedCron.trim() || !schedPrompt.trim()}
              onClick={() => void handleCreateSchedule()}
              className="shrink-0 rounded-lg bg-ink px-2.5 py-1 text-xs font-medium text-canvas disabled:opacity-50"
            >
              创建
            </button>
          </div>
        </div>

        {schedules.length > 0 ? (
          <ul className="space-y-1.5 border-t border-line pt-2">
            {schedules.map((s) => {
              const occs = occurrencesBySched[s.id] ?? [];
              return (
                <li key={s.id} className="rounded-lg bg-canvas p-2 text-[11px]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-medium text-ink">
                      {s.name} · {s.cronExpr} ({s.timezone})
                    </span>
                    <div className="flex shrink-0 items-center gap-2">
                      {s.enabled && (
                        <button disabled={busy} onClick={() => void runNow(s.id)}>
                          立即运行
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleToggleSchedule(s.id, !s.enabled)}
                        className="text-secondary hover:text-ink"
                      >
                        {s.enabled ? "暂停" : "启用"}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleDeleteSchedule(s.id)}
                        className="text-secondary hover:text-ink"
                      >
                        删除
                      </button>
                    </div>
                  </div>
                  {s.enabled && s.nextRunAt && (
                    <p className="text-secondary">
                      下次执行 · {new Date(s.nextRunAt).toLocaleString()}
                    </p>
                  )}{" "}
                  {occs.length > 0 && (
                    <details
                      open={occs.some((o) => o.id === focusId) || undefined}
                      className="mt-1 text-[11px] text-secondary"
                    >
                      <summary className="cursor-pointer">
                        最近记录 · {occurrenceLabels[occs[0]!.status]}
                      </summary>
                      <ul>
                        {occs.map((occ) => (
                          <li
                            key={occ.id}
                            data-focus={occ.id === focusId}
                            className="data-[focus=true]:text-accent flex flex-wrap items-center justify-between gap-1 py-1"
                          >
                            <span>
                              {new Date(occ.scheduledFor).toLocaleString()} ·{" "}
                              {occurrenceLabels[occ.status]}{" "}
                              {occ.reason && "（" + occ.reason + "）"}
                            </span>
                            {occ.retryOf && <span title={occ.retryOf}>手动重试</span>}
                            {occ.retried && <span>已重试</span>}
                            {occ.errorCode && <span>{occ.errorCode}</span>}
                            {s.enabled &&
                              occ.status === "failed" &&
                              !occ.retried &&
                              !occ.runId &&
                              ["conversation_prepare_failed", "start_failed"].includes(
                                occ.reason ?? "",
                              ) && (
                                <button
                                  type="button"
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
                                className="rounded-lg border border-line px-2 py-1 text-ink disabled:opacity-50"
                                onClick={() => void handleCancelOccurrence(occ)}
                              >
                                取消本次执行
                              </button>
                            )}
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="text-[11px] text-secondary">暂无定时任务。</p>
        )}
      </div>
    </>
  );
}
