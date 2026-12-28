import { useEffect, useMemo, useState, type FormEvent } from "react";
import type { Workspace } from "../../app/controller.js";
import {
  clock,
  fillTemplate,
  localDate,
  minutes,
  ruleFor,
  type TaskSeed,
} from "../../app/task-draft.js";
import { Desktop, type Schedule, type TaskRequest, type TaskTemplate } from "../../bindings.gen.js";
import type { Labels, Locale } from "../../i18n/index.js";

export type EditorSeed = TaskSeed & { template?: TaskTemplate | "new" };
const kinds = ["once", "daily", "weekdays", "weekly", "monthly", "interval"] as const;
const days = [1, 2, 3, 4, 5, 6, 0];
function dayName(day: number, locale: Locale) {
  return new Date(2023, 0, 1 + day).toLocaleDateString(locale, { weekday: "short" });
}
export function describeSchedule(rule: Schedule, t: Labels, locale: Locale) {
  const p = t.planner;
  if (rule.kind === "interval")
    return p.everyMinutes.replace("{n}", String(rule.interval)) + " · " + rule.zone;
  const base =
    rule.kind === "monthly"
      ? p.monthly + " · " + rule.monthDay
      : rule.kind === "weekly"
        ? rule.weekdays.map((d) => dayName(d, locale)).join(" / ")
        : rule.kind === "weekdays"
          ? p.weekdays
          : p.daily;
  return base + " · " + clock(rule.minute) + " · " + rule.zone;
}

function zoneOptions(local: string) {
  const api = Intl as typeof Intl & { supportedValuesOf?: (key: "timeZone") => string[] };
  return Array.from(new Set([local, "UTC", ...(api.supportedValuesOf?.("timeZone") ?? [])]));
}

function CalendarFields({
  rule,
  change,
  locale,
  t,
}: {
  rule: Schedule;
  change: (value: Schedule) => void;
  locale: Locale;
  t: Labels;
}) {
  const p = t.planner;
  const zones = useMemo(() => zoneOptions(rule.zone), [rule.zone]);
  return (
    <>
      {rule.kind === "weekly" && (
        <div className="calendar-days" role="group" aria-label={p.days}>
          {days.map((day) => {
            const selected = rule.weekdays.includes(day);
            return (
              <button
                type="button"
                key={day}
                aria-pressed={selected}
                onClick={() =>
                  change({
                    ...rule,
                    weekdays: days.filter((d) =>
                      d === day ? !selected : rule.weekdays.includes(d),
                    ),
                  })
                }
              >
                {dayName(day, locale)}
              </button>
            );
          })}
        </div>
      )}
      {rule.kind === "monthly" && (
        <label>
          {p.dayOfMonth}
          <input
            type="number"
            min={1}
            max={31}
            required
            value={rule.monthDay || ""}
            onChange={(e) => change({ ...rule, monthDay: Number(e.target.value) })}
          />
          <small>{p.shortMonth}</small>
        </label>
      )}
      <div className="form-pair">
        {rule.kind === "interval" ? (
          <label>
            {p.intervalMinutes}
            <input
              name="interval"
              type="number"
              required
              min={5}
              max={10080}
              value={rule.interval || ""}
              onChange={(e) => change({ ...rule, interval: Number(e.target.value) })}
            />
          </label>
        ) : (
          <label>
            {p.localTime}
            <input
              name="at"
              type="time"
              required
              value={rule.minute < 0 ? "" : clock(rule.minute)}
              onChange={(e) =>
                change({ ...rule, minute: e.target.value ? minutes(e.target.value) : -1 })
              }
            />
          </label>
        )}
        <label>
          {p.zone}
          <select
            name="zone"
            value={rule.zone}
            onChange={(e) => change({ ...rule, zone: e.target.value })}
          >
            {zones.map((zone) => (
              <option key={zone}>{zone}</option>
            ))}
          </select>
        </label>
      </div>
      <label>
        {p.missed}
        <select
          name="missed"
          value={rule.skipMissed ? "skip" : "once"}
          onChange={(e) => change({ ...rule, skipMissed: e.target.value === "skip" })}
        >
          <option value="once">{p.catchUp}</option>
          <option value="skip">{p.skip}</option>
        </select>
      </label>
    </>
  );
}

function usePreview(revision: number, rule?: Schedule) {
  const [preview, setPreview] = useState<{ rule: Schedule; dates: number[] }>();
  useEffect(() => {
    if (!rule) return;
    let live = true;
    const handle = setTimeout(() => {
      void Desktop.previewSchedule(revision, rule).then(
        (dates) => {
          if (live) setPreview({ rule, dates });
        },
        () => {
          if (live) setPreview({ rule, dates: [] });
        },
      );
    }, 120);
    return () => {
      live = false;
      clearTimeout(handle);
    };
  }, [rule, revision]);
  return preview && preview.rule === rule ? preview.dates : undefined;
}

export function TaskEditor({
  app,
  seed,
  busy,
  submit,
  cancel,
  chat,
}: {
  app: Workspace;
  seed: EditorSeed;
  busy: boolean;
  submit: (request: Partial<TaskRequest> & { action: string }) => void;
  cancel: () => void;
  chat: boolean;
}) {
  const { state: s, locale, t } = app;
  const p = t.planner;
  const { original, template } = seed;
  const [title, setTitle] = useState(seed.title);
  const [goal, setGoal] = useState(seed.goal);
  const [args, setArgs] = useState("");
  const [date, setDate] = useState(seed.date ?? "");
  const [rule, setRule] = useState(seed.schedule);
  const [worktree, setWorktree] = useState(false);
  const [runAfterQuit, setRunAfterQuit] = useState(original?.runAfterQuit ?? false);
  const [hasBase, setHasBase] = useState<boolean>();
  const [error, setError] = useState("");
  const preview = usePreview(s.revision, rule);
  const chosen =
    original?.provider ?? s.profiles.find((v) => v.id === s.active.source)?.id ?? s.profiles[0]?.id;
  const available = s.profiles.some((v) => v.id === chosen);
  const defaultModel = available ? chosen : "";
  const needsArgs = !template && goal.includes("$ARGUMENTS");
  const once = !rule && !template;
  const disabled =
    busy ||
    (rule && !preview?.length) ||
    (worktree && !hasBase) ||
    (!template && !s.profiles.length);
  useEffect(() => {
    if (!once) return;
    let current = true;
    setHasBase(undefined);
    void Desktop.gitSummary(s.revision).then(
      (summary) => {
        if (current) setHasBase(!!summary.head && !summary.unborn);
      },
      () => {
        if (current) setHasBase(false);
      },
    );
    return () => {
      current = false;
    };
  }, [once, s.revision]);
  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (disabled) return;
    const name = title.trim();
    const text = (needsArgs ? fillTemplate(goal, args) : goal).trim();
    if (!name || !text || (needsArgs && !args.trim())) return;
    if (Array.from(text).length > 16000) {
      setError(p.tooLong);
      return;
    }
    if (template) {
      submit({
        action: "template-save",
        title: name,
        goal: text,
        ...(template === "new" ? {} : { id: template.id, version: template.version }),
      });
      return;
    }
    const provider = String(new FormData(e.currentTarget).get("provider") ?? "");
    if (rule) {
      submit({
        action: "routine-save",
        title: name,
        goal: text,
        provider,
        schedule: rule,
        runAfterQuit,
        id: original?.id ?? "",
        version: original?.version,
      });
      return;
    }
    const start = date ? new Date(date) : undefined;
    if (
      start &&
      (!Number.isFinite(start.getTime()) ||
        start.getTime() <= Date.now() ||
        localDate(start) + "T" + clock(start.getHours() * 60 + start.getMinutes()) !== date)
    ) {
      setError(t.taskSetTime);
      return;
    }
    submit({
      action: "create",
      title: name,
      goal: text,
      provider,
      start: start?.getTime() ?? 0,
      zone: start ? Intl.DateTimeFormat().resolvedOptions().timeZone : undefined,
      worktree,
      runAfterQuit,
    });
  }
  function selectKind(kind: string) {
    setError("");
    setWorktree(false);
    if (kind === "once") {
      setRule(undefined);
      return;
    }
    const next = ruleFor(kind, rule?.zone);
    if (rule) {
      if (rule.kind !== "interval" && kind !== "interval") next.minute = rule.minute;
      next.skipMissed = rule.skipMissed;
    }
    setRule(next);
  }
  const heading = template
    ? template === "new"
      ? p.newTemplate
      : p.editTemplate
    : original
      ? p.editRoutine
      : rule
        ? p.newRoutine
        : t.newTask;
  return (
    <div className="modal-body task-form">
      <form className="stack" onSubmit={save}>
        <h3>
          {heading}
          {!template && " · " + (original?.project ?? s.project)}
        </h3>
        <p>{template ? p.templateHint : rule ? p.readOnly : t.taskDetails}</p>
        {chat && (
          <div className="task-draft-note">
            <strong>
              {rule ? describeSchedule(rule, t, locale) : date?.replace("T", " ") || p.chooseTime}
            </strong>
            <p>{p.draftHint}</p>
          </div>
        )}
        <label>
          {t.taskName}
          <input
            name="title"
            autoFocus
            required
            maxLength={100}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        <label>
          {t.taskGoal}
          <textarea
            name="goal"
            rows={4}
            maxLength={16000}
            required
            value={goal}
            onChange={(e) => setGoal(e.target.value)}
          />
        </label>
        {needsArgs && (
          <label>
            {p.arguments}
            <input
              name="arguments"
              maxLength={2000}
              value={args}
              onChange={(e) => setArgs(e.target.value)}
              required
            />
          </label>
        )}
        <p className="footnote">{p.substitutions}</p>
        {!template && (
          <>
            <div className="form-pair">
              <label>
                {t.model}
                <select name="provider" defaultValue={defaultModel} required>
                  {!available && (
                    <option value="" disabled>
                      {t.taskChooseModel}
                    </option>
                  )}
                  {s.profiles.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name} · {v.model}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                {p.cadence}
                <select
                  name="repeat"
                  value={rule?.kind ?? "once"}
                  onChange={(e) => selectKind(e.target.value)}
                >
                  {kinds
                    .filter((k) => k !== "once" || !original)
                    .map((k) => (
                      <option key={k} value={k}>
                        {p[k]}
                      </option>
                    ))}
                </select>
              </label>
            </div>
            {!available && (
              <p role="status">{s.profiles.length ? t.taskReplaceModel : t.taskAddModel}</p>
            )}
            {rule ? (
              <>
                <CalendarFields rule={rule} change={setRule} locale={locale} t={t} />
                <div className="task-upcoming" role="status" data-test="plan-preview">
                  <strong>{p.upcoming}</strong>
                  {!preview
                    ? p.checking
                    : !preview.length
                      ? p.invalid
                      : preview.map((v) => (
                          <time key={v} dateTime={new Date(v).toISOString()}>
                            {new Date(v).toLocaleString(locale, {
                              timeZone: rule.zone,
                              dateStyle: "medium",
                              timeStyle: "short",
                            })}
                          </time>
                        ))}
                </div>
              </>
            ) : (
              <>
                <label>
                  {seed.needsTime ? p.chooseTime : t.taskWhen}
                  <input
                    name="date"
                    type="datetime-local"
                    value={date}
                    required={seed.needsTime}
                    onChange={(e) => {
                      setError("");
                      setDate(e.target.value);
                    }}
                  />
                </label>
                {(hasBase || worktree) && (
                  <label className="task-worktree-option">
                    <span>
                      <input
                        type="checkbox"
                        data-test="task-worktree"
                        disabled={(!worktree && !hasBase) || busy}
                        checked={worktree}
                        onChange={(e) => setWorktree(e.target.checked)}
                      />
                      {t.taskWorktree}
                    </span>
                    <small>
                      {hasBase === false ? t.taskWorktreeNeedsRepo : t.taskWorktreeHint}
                    </small>
                  </label>
                )}
                {!seed.needsTime && <p className="footnote">{t.taskStartNote}</p>}
              </>
            )}
            <label className="task-worktree-option">
              <span>
                <input
                  type="checkbox"
                  data-test="task-after-quit"
                  disabled={busy}
                  checked={runAfterQuit}
                  onChange={(e) => setRunAfterQuit(e.target.checked)}
                />
                {t.taskAfterQuit}
              </span>
              <small>{runAfterQuit ? t.taskAfterQuitHint : t.taskWhileOpen}</small>
            </label>
          </>
        )}
        {error && (
          <div role="alert" className="error">
            {error}
          </div>
        )}
        <div className="buttons task-submit">
          {chat && !app.suggestion && (
            <button className="secondary" disabled={busy} type="button" onClick={app.sendNormally}>
              {p.chatOnly}
            </button>
          )}
          <button
            type="button"
            className="secondary"
            data-test="cancel-draft"
            disabled={busy}
            onClick={cancel}
          >
            {t.cancel}
          </button>
          <button
            className="primary"
            type="submit"
            disabled={disabled || !title.trim() || !goal.trim() || (needsArgs && !args.trim())}
            data-test="run-task"
          >
            {template
              ? p.saveTemplate
              : rule
                ? p.enable
                : date || seed.needsTime
                  ? t.taskLater
                  : t.taskRun}
          </button>
        </div>
      </form>
    </div>
  );
}
