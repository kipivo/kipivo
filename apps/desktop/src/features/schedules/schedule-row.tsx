import { Badge, uiButton, type BadgeTone } from "@kipivo/ui";
import { ChevronDown } from "@kipivo/ui/icons";
import type { ScheduleSummary, ScheduleOccurrence, ScheduleCommand } from "../../mygo.gen";
import { cadence, instantLabel, occurrenceLabels, occurrenceNote, target } from "./schedule";

function badgeTone(status: ScheduleOccurrence["status"]): BadgeTone {
  if (status === "completed") return "success";
  if (status === "running") return "warning";
  if (status === "failed" || status === "blocked") return "danger";
  return "neutral";
}

const states: Record<string, string> = {
  paused: "已暂停",
  cancelled: "已取消",
  consumed: "已结束",
};

export function ScheduleRow({
  item: s,
  expanded,
  focusId,
  busy,
  loading,
  toggle,
  invoke,
  review,
}: {
  item: ScheduleSummary;
  expanded: boolean;
  focusId: string;
  busy: boolean;
  loading: boolean;
  toggle: () => void;
  invoke: (command: ScheduleCommand) => void;
  review: (op: "resume" | "replace" | "occurrence.retry", occurrenceId?: string) => void;
}) {
  const occs = s.history ?? [];
  const legacy = s.action === "legacy";
  const editable = s.state === "paused" || s.enabled;
  function retryable(o: ScheduleOccurrence) {
    if (o.status !== "failed" || o.retried || o.runId) return false;
    if (legacy)
      return s.enabled && ["conversation_prepare_failed", "start_failed"].includes(o.reason ?? "");
    return (
      s.action === "agent.prompt" &&
      (s.enabled || s.state === "consumed") &&
      o.kind !== "retry" &&
      o.reason === "not_admitted" &&
      o.revision === s.revision
    );
  }
  function retry(o: ScheduleOccurrence) {
    if (!legacy) review("occurrence.retry", o.id);
    else if (window.confirm("使用当前任务设置重试这次未启动的任务？"))
      invoke({ "cron.retry": { scheduleId: s.id, occurrenceId: o.id } });
  }
  return (
    <li className="space-y-2 px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate font-medium text-ink">{s.name}</span>
            <span className="text-secondary">
              {s.cronExpr || cadence(s.rule)} · {s.timezone}
            </span>
            {!s.enabled && <Badge tone="neutral">{states[s.state]}</Badge>}
          </div>
          {s.enabled && s.nextRunAt && (
            <p className="mt-0.5 text-secondary tabular-nums">
              下次执行 · {instantLabel(s.nextRunAt, s.timezone)}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {legacy && s.enabled && (
            <button
              type="button"
              className={uiButton.secondary}
              disabled={busy}
              onClick={() => invoke({ "cron.run": s.id })}
            >
              立即运行
            </button>
          )}
          {editable && (
            <>
              {!legacy && (
                <button
                  type="button"
                  className={uiButton.secondary}
                  disabled={busy}
                  onClick={() => review("replace")}
                >
                  编辑
                </button>
              )}
              <button
                type="button"
                disabled={busy}
                className={uiButton.secondary}
                onClick={() => (s.enabled ? invoke({ pause: target(s) }) : review("resume"))}
              >
                {s.enabled ? "暂停" : "恢复"}
              </button>
              {!legacy && (
                <button
                  type="button"
                  className={uiButton.secondary}
                  disabled={busy}
                  onClick={() => {
                    if (window.confirm("取消后将停止后续执行，保留执行记录。确定取消此任务？"))
                      invoke({ cancel: target(s) });
                  }}
                >
                  取消任务
                </button>
              )}
            </>
          )}
          <button
            type="button"
            disabled={busy}
            className={uiButton.danger}
            onClick={() => {
              if (window.confirm("删除定时任务及全部执行记录和结果？"))
                invoke({ delete: target(s) });
            }}
          >
            删除
          </button>
        </div>
      </div>
      {s.latestStatus && (
        <div>
          <button
            type="button"
            aria-expanded={expanded}
            className="flex items-center gap-1.5 rounded-md py-1 text-[11px] font-medium text-secondary transition-colors hover:text-ink"
            onClick={toggle}
          >
            <ChevronDown size={13} className={expanded ? "rotate-180" : ""} />
            <span>最近记录 · {occurrenceLabels[s.latestStatus]}</span>
          </button>
          {expanded && loading && !occs.length && (
            <p className="text-[11px] text-secondary">正在读取执行记录…</p>
          )}
          {expanded && occs.length > 0 && (
            <ul className="divide-y divide-line">
              {occs.map((occ) => (
                <li
                  key={occ.id}
                  data-focus={occ.id === focusId}
                  className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs text-secondary data-[focus=true]:text-accent"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="tabular-nums">
                      {instantLabel(occ.scheduledFor, s.timezone)}
                    </span>
                    <Badge tone={badgeTone(occ.status)} dot live={occ.status === "running"}>
                      {occurrenceLabels[occ.status]}
                    </Badge>
                    {occurrenceNote({
                      reason: occ.reason ?? "",
                      errorCode: occ.errorCode,
                      coalesced: occ.coalesced,
                    })}
                    {occ.retryOf && <span>手动重试</span>}
                    {occ.retried && <span>已重试</span>}
                    {occ.errorCode && occ.errorCode !== occ.reason && (
                      <span className="font-mono">{occ.errorCode}</span>
                    )}
                  </div>
                  {retryable(occ) && (
                    <button
                      type="button"
                      className={uiButton.secondary}
                      disabled={busy}
                      onClick={() => retry(occ)}
                    >
                      重试本次
                    </button>
                  )}
                  {((occ.status === "running" && occ.runId) ||
                    (!legacy && occ.status === "pending")) && (
                    <button
                      type="button"
                      disabled={busy}
                      className={uiButton.danger}
                      onClick={() =>
                        invoke({ "occurrence.stop": { occurrenceId: occ.id, runId: occ.runId } })
                      }
                    >
                      取消本次执行
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </li>
  );
}
