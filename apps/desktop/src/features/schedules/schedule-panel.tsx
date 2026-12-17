import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { readOnMount } from "../../lib/read-on-mount";
import { useScheduleRead } from "./useScheduleRead";
import { SettingsCard, SettingsSection, uiButton, uiField } from "@kipivo/ui";
import { pendingKey, reviewSchedule, scheduleError } from "./bridge";
import {
  ScheduleEditor,
  PendingSchedule,
  type ScheduleEdit,
  type ScheduleSettings,
} from "./schedule-editor";
import { ScheduleRow } from "./schedule-row";
import { useScheduleReceipt } from "./useScheduleReceipt";
import { editForm, emptySchedule, localZone, target } from "./schedule";
import { formatAppError } from "../../lib/app-error";
import { TaskInbox } from "./task-inbox";
import {
  Automations,
  type Info,
  Schedules,
  type ScheduleSummary,
  type ScheduleCommand,
} from "../../mygo.gen";
const DEFAULT_PROVIDER_ID = "fixture";
const DEFAULT_MODEL_ID = "fixture-text";
export function SchedulePanel({
  workspaceId,
  settings,
  modelReady,
  selectedBotId,
  selectedProviderId,
  modelId,
  openResult,
  focusId,
}: {
  selectedBotId: string;
  workspaceId: string;
  settings: ScheduleSettings;
  modelReady: boolean;
  selectedProviderId: string;
  modelId: string;
  openResult: (id: string, message: string) => Promise<boolean>;
  focusId: string;
}) {
  const [catalog, setCatalog] = useState<{ bot: string; items: Info[] }>();
  const skills = catalog?.bot === selectedBotId ? catalog.items : [];
  const [choice, setChoice] = useState<{ bot: string; name: string }>();
  const skill = skills.find((s) => choice?.bot === selectedBotId && s.name === choice?.name);
  useEffect(
    () =>
      readOnMount(
        () => Automations.listSkills(selectedBotId),
        (rows) => setCatalog({ bot: selectedBotId, items: (rows ?? []).filter((s) => s.enabled) }),
      ),
    [selectedBotId],
  );
  const [edit, setEdit] = useState<ScheduleEdit>();
  const scope = pendingKey(workspaceId);
  const receipt = useScheduleReceipt(scope);
  const editor = useRef<HTMLDivElement>(null);
  const preview = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => preview.current?.abort(), []);
  useLayoutEffect(() => {
    if (edit) editor.current?.scrollIntoView({ block: "nearest" });
  }, [edit]);
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [zone, setZone] = useState(localZone);
  const [refreshKey, setRefreshKey] = useState(0);
  const [schedules, setSchedules] = useState<ScheduleSummary[]>([]);
  const [schedName, setSchedName] = useState("");
  const [schedCron, setSchedCron] = useState("0 9 * * *");
  const [schedPrompt, setSchedPrompt] = useState("");
  const [schedMissedPolicy, setSchedMissedPolicy] = useState<"skip" | "run_once">("skip");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const expandedIds = Object.keys(expanded).filter((id) => expanded[id]);
  const { loading, invalidatePending } = useScheduleRead(
    JSON.stringify([refreshKey, focusId, expandedIds]),
    async () => {
      const { overview } = await Schedules.query({
        overview: { expanded: expandedIds, focus: focusId },
      });
      if (!overview) throw new Error("Missing schedule overview");
      return overview;
    },
    (overview) => {
      setSchedules(overview.items ?? []);
      setEnabled(overview.notifications);
      setReadError(null);
    },
    () => setReadError("无法刷新定时任务，请稍后重试"),
  );

  async function invoke(command: ScheduleCommand) {
    setBusy(true);
    setErrorMessage(null);
    try {
      await Schedules.invoke(command);
      setRefreshKey((n) => n + 1);
    } catch (error) {
      setErrorMessage(scheduleError(error));
    } finally {
      setBusy(false);
    }
  }

  async function review(
    item: ScheduleSummary,
    operation: "replace" | "resume" | "occurrence.retry",
    occurrenceId?: string,
  ) {
    const controller = new AbortController();
    preview.current = controller;
    const { signal } = controller;
    setBusy(true);
    setErrorMessage(null);
    try {
      const request = { operation, ...target(item), occurrenceId };
      if (operation === "replace") {
        const { detail } = await Schedules.query.with({ signal })({ detail: item.id });
        if (!detail || detail.id !== item.id || detail.revision !== item.revision)
          throw new Error("schedule.changed");
        if (!signal.aborted) setEdit({ request: { ...request, form: editForm(detail) } });
      } else {
        const proposal = await reviewSchedule(request, signal);
        if (!signal.aborted) setEdit({ request, proposal });
      }
    } catch (error) {
      if (!signal.aborted) setErrorMessage(scheduleError(error));
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  async function handleCreateSchedule() {
    if (!schedName.trim() || !schedCron.trim() || !schedPrompt.trim()) return;
    setBusy(true);
    setErrorMessage(null);
    try {
      const result = await Schedules.invoke({
        "cron.create": {
          botId: selectedBotId || undefined,
          name: schedName.trim(),
          cronExpr: schedCron.trim(),
          timezone: zone,
          prompt:
            (skill ? (skill.template ? "/" : "/skill:") + skill.name + " " : "") +
            schedPrompt.trim(),
          providerId: selectedProviderId,
          modelId: selectedProviderId === DEFAULT_PROVIDER_ID ? DEFAULT_MODEL_ID : modelId.trim(),
          missedPolicy: schedMissedPolicy,
        },
      });
      const created = result["cron.create"];
      if (!created) throw new Error("Missing cron result");
      invalidatePending();
      setSchedules((prev) => [created, ...prev.filter((item) => item.id !== created.id)]);
      setChoice(undefined);
      setSchedName("");
      setSchedPrompt("");
    } catch (error) {
      setErrorMessage(formatAppError(error, "创建定时任务失败"));
    } finally {
      setBusy(false);
    }
  }

  async function toggle(value: boolean) {
    setBusy(true);
    setErrorMessage(null);
    try {
      const { notifications: ok } = await Schedules.invoke({ notifications: value });
      if (ok == null) throw new Error("Missing notification setting");
      invalidatePending();
      setEnabled(ok);
      if (value && !ok) setErrorMessage("系统通知不可用，请在此查看执行记录。");
    } catch {
      setErrorMessage("系统通知设置失败");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-5 text-xs">
      <TaskInbox
        openWeb={(botId) => settings("联网", botId)}
        key={focusId}
        focus={focusId}
        refreshKey={refreshKey}
        openResult={openResult}
      />
      {(errorMessage || readError) && (
        <p role="alert" className="rounded-xl bg-hover px-3.5 py-2.5 text-xs text-accent">
          {errorMessage || readError}
        </p>
      )}

      <PendingSchedule receipt={receipt} />
      <SettingsSection
        title="定时任务"
        action={
          !edit && (
            <button
              type="button"
              className={uiButton.primary}
              disabled={busy || !selectedBotId || !!receipt.unknown}
              onClick={() =>
                setEdit({
                  request: { operation: "create", botId: selectedBotId, form: emptySchedule(zone) },
                })
              }
            >
              新建定时任务
            </button>
          )
        }
      >
        {edit ? (
          <SettingsCard>
            <div ref={editor} className="px-4 py-1">
              <ScheduleEditor
                initial={edit}
                scope={scope}
                model={modelReady ? { providerId: selectedProviderId, modelId } : undefined}
                settings={settings}
                accepted={() => {
                  setEdit(undefined);
                  setRefreshKey((n) => n + 1);
                }}
                close={() => setEdit(undefined)}
                unknown={receipt.refresh}
              />
            </div>
          </SettingsCard>
        ) : (
          <p className="text-secondary">
            可以设置一次性提醒、周期提醒或定时生成内容。请保持 Kipivo 或后台服务运行。
          </p>
        )}
      </SettingsSection>
      <SettingsSection title="通知与时区">
        <SettingsCard>
          <label className="flex cursor-pointer items-center justify-between gap-3 px-4 py-3">
            <span className="font-medium text-ink">任务结束时发送系统通知</span>
            <input
              type="checkbox"
              className="accent-accent"
              checked={enabled}
              disabled={busy}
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

      <SettingsSection title="高级 · Cron 任务">
        <SettingsCard>
          <div className="space-y-2.5 px-4 py-3">
            <p className="text-[11px] leading-relaxed text-secondary">
              按 Cron 表达式执行提示词，使用独立的定时授权，每次运行可能产生费用。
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
                  disabled={
                    busy || !!edit || !schedName.trim() || !schedCron.trim() || !schedPrompt.trim()
                  }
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
              {schedules.map((s) => (
                <ScheduleRow
                  key={s.id}
                  item={s}
                  expanded={expanded[s.id] ?? s.focused ?? false}
                  focusId={focusId}
                  loading={loading}
                  busy={busy || !!edit}
                  toggle={() =>
                    setExpanded((prev) => ({ ...prev, [s.id]: !(prev[s.id] ?? s.focused) }))
                  }
                  invoke={(command) => void invoke(command)}
                  review={(op, id) => void review(s, op, id)}
                />
              ))}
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
