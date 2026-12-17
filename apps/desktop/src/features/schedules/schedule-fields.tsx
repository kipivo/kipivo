import { cn, uiButton, uiField } from "@kipivo/ui";
import type { ScheduleForm } from "../../mygo.gen";
import { changeAction, changeFrequency, weekdays, type ScheduleModel } from "./schedule";

export function ScheduleFields({
  value: f,
  onChange,
  model,
  offsets,
  issue,
}: {
  value: ScheduleForm;
  onChange: (form: ScheduleForm) => void;
  model?: ScheduleModel;
  offsets?: string[];
  issue?: string;
}) {
  const update = (fields: Partial<ScheduleForm>) => onChange({ ...f, ...fields });
  const series = f.kind !== "once";
  const end = f.count != null ? "count" : f.until != null ? "until" : "never";
  const agent = f.action === "agent.prompt";
  const startLabel =
    f.kind === "once" ? "执行时间" : f.kind === "calendar" ? "开始时间（可选）" : "首次执行时间";
  return (
    <div className="grid grid-cols-1 gap-3 text-xs text-secondary sm:grid-cols-2">
      <label className="grid min-w-0 gap-1">
        任务名称
        <input
          className={uiField}
          maxLength={80}
          value={f.name}
          onChange={(e) => update({ name: e.target.value })}
        />
      </label>
      <label className="grid min-w-0 gap-1">
        执行方式
        <select
          className={uiField}
          value={f.action}
          onChange={(e) => onChange(changeAction(f, e.target.value, model))}
        >
          <option value="local.reminder">本机文字提醒</option>
          <option value="local.clock">读取本机时间</option>
          <option value="agent.prompt">让模型生成回答</option>
        </select>
      </label>
      {f.action !== "local.clock" && (
        <label className="col-span-full grid min-w-0 gap-1">
          {agent ? "发给模型的指令" : "提醒内容"}
          <textarea
            className={cn(uiField, "resize-y leading-5")}
            rows={2}
            value={f.text}
            onChange={(e) => update({ text: e.target.value })}
          />
        </label>
      )}
      {agent && (
        <>
          <div className="col-span-full flex flex-wrap items-center gap-2">
            <span className="break-all">模型 · {f.modelId || "尚未选择"}</span>
            {model && (model.providerId !== f.providerId || model.modelId !== f.modelId) && (
              <button type="button" className={uiButton.secondary} onClick={() => update(model)}>
                使用当前模型 {model.modelId}
              </button>
            )}
          </div>
          <label className="grid min-w-0 gap-1">
            每次 Token 预算（选填）
            <input
              className={cn(uiField, "tabular-nums")}
              type="number"
              min={1}
              max={100000000}
              placeholder="留空跟随模型"
              value={f.tokenLimit ?? ""}
              onChange={({ currentTarget: input }) =>
                update({
                  tokenLimit:
                    input.value === "" && !input.validity.badInput
                      ? undefined
                      : Number(input.value),
                })
              }
            />
          </label>
          <label className="flex items-center gap-2 text-ink">
            <input
              type="checkbox"
              className="accent-accent"
              checked={!!f.requireSearch}
              onChange={(e) => update({ requireSearch: e.target.checked })}
            />
            每次必须联网搜索
          </label>
        </>
      )}
      <label className="grid min-w-0 gap-1">
        重复规则
        <select
          className={uiField}
          value={f.frequency ?? f.kind}
          onChange={(e) => onChange(changeFrequency(f, e.target.value))}
        >
          <option value="once">仅一次</option>
          <option value="interval">固定间隔</option>
          <option value="daily">每天</option>
          <option value="weekly">每周</option>
          <option value="monthly">每月</option>
        </select>
      </label>
      <label className="grid min-w-0 gap-1">
        执行时区
        <input
          className={uiField}
          spellCheck={false}
          autoCorrect="off"
          autoCapitalize="none"
          placeholder="Asia/Shanghai"
          value={f.timezone}
          onChange={(e) =>
            update({ timezone: e.target.value, offset: undefined, untilOffset: undefined })
          }
        />
      </label>
      {f.frequency === "weekly" && (
        <fieldset className="col-span-full">
          <legend className="mb-1">执行日</legend>
          <div className="flex flex-wrap gap-1.5">
            {[1, 2, 3, 4, 5, 6, 0].map((d) => {
              const selected = f.weekdays?.includes(d) ?? false;
              return (
                <button
                  type="button"
                  key={d}
                  aria-pressed={selected}
                  className={cn(selected ? uiButton.primary : uiButton.secondary, "px-2")}
                  onClick={() =>
                    update({
                      weekdays: selected
                        ? f.weekdays?.filter((w) => w !== d)
                        : [...(f.weekdays ?? []), d],
                    })
                  }
                >
                  周{weekdays[d]}
                </button>
              );
            })}
          </div>
        </fieldset>
      )}
      {f.frequency === "monthly" && (
        <label className="grid min-w-0 gap-1">
          每月几号
          <input
            className={uiField}
            type="number"
            min={1}
            max={31}
            value={f.monthDay ?? ""}
            onChange={(e) => update({ monthDay: Number(e.target.value) })}
          />
        </label>
      )}
      {f.kind === "calendar" && (
        <label className="grid min-w-0 gap-1">
          当地时间
          <input
            className={uiField}
            type="time"
            value={f.clock ?? ""}
            onChange={(e) => update({ clock: e.target.value })}
          />
        </label>
      )}
      {f.kind === "interval" && (
        <label className="grid min-w-0 gap-1">
          间隔分钟数
          <input
            className={uiField}
            type="number"
            min={1}
            step="any"
            value={f.intervalSeconds != null ? f.intervalSeconds / 60 : ""}
            onChange={(e) => update({ intervalSeconds: Math.round(Number(e.target.value) * 60) })}
          />
        </label>
      )}
      <label className="grid min-w-0 gap-1">
        {startLabel}
        <input
          type="datetime-local"
          step={1}
          className={uiField}
          value={f.at ?? ""}
          onChange={(e) => update({ at: e.target.value, offset: undefined })}
        />
      </label>
      {series && (
        <label className="grid min-w-0 gap-1">
          结束条件
          <select
            className={uiField}
            value={end}
            onChange={(e) =>
              update({
                count: e.target.value === "count" ? 1 : undefined,
                until: e.target.value === "until" ? "" : undefined,
                untilOffset: undefined,
              })
            }
          >
            <option value="never">持续执行</option>
            <option value="count">按次数</option>
            <option value="until">按截止时间</option>
          </select>
        </label>
      )}
      {series && end === "count" && (
        <label className="grid min-w-0 gap-1">
          计划执行次数
          <input
            className={uiField}
            type="number"
            min={1}
            max={1000000}
            value={f.count}
            onChange={(e) => update({ count: Number(e.target.value) })}
          />
        </label>
      )}
      {series && end === "until" && (
        <label className="grid min-w-0 gap-1">
          截止时间（含）
          <input
            className={uiField}
            type="datetime-local"
            step={1}
            value={f.until}
            onChange={(e) => update({ until: e.target.value, untilOffset: undefined })}
          />
        </label>
      )}
      <label className="grid min-w-0 gap-1">
        错过两分钟后
        <select
          className={uiField}
          value={f.missedPolicy}
          onChange={(e) =>
            update({ missedPolicy: e.target.value === "skip" ? "skip" : "run_once" })
          }
        >
          <option value="run_once">补执行最近一次</option>
          <option value="skip">跳过</option>
        </select>
      </label>
      {!!offsets?.length && (
        <div className="col-span-full flex flex-wrap gap-1.5">
          {offsets.map((offset) => (
            <button
              type="button"
              key={offset}
              className={uiButton.secondary}
              onClick={() =>
                update(issue === "choose_until_offset" ? { untilOffset: offset } : { offset })
              }
            >
              选择 UTC{offset}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
