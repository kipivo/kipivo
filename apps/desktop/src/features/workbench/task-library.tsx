import { Bell, CalendarClock, CheckCheck, FileText, ListChecks, Play, Repeat2 } from "lucide-react";
import { useState } from "react";
import type { Workspace } from "../../app/controller.js";
import { ruleFor } from "../../app/task-draft.js";
import type { TaskList, TaskTemplate } from "../../bindings.gen.js";
import { errorKey } from "../../i18n/index.js";
import { describeSchedule, type EditorSeed } from "./task-editor.js";

export type TaskPage = "runs" | "routines" | "templates" | "notifications";
export const active = (status: string) =>
  ["queued", "provisioning", "running", "canceling", "interrupting"].includes(status);

type Props = {
  app: Workspace;
  view: TaskList;
  busy: boolean;
  canCreate: boolean;
  edit: (seed: EditorSeed) => void;
  perform: (action: string, id?: string, version?: string) => Promise<TaskList | undefined>;
  history: (id: string) => void;
};
export function TaskTabs({
  app,
  page,
  select,
  busy,
  unread,
}: {
  app: Workspace;
  page: TaskPage;
  select: (next: TaskPage) => void;
  busy: boolean;
  unread: number;
}) {
  const p = app.t.planner;
  return (
    <nav className="task-tabs" aria-label={app.t.activity}>
      {(
        [
          ["runs", ListChecks],
          ["routines", Repeat2],
          ["templates", FileText],
          ["notifications", Bell],
        ] as const
      ).map(([id, Icon]) => (
        <button
          key={id}
          type="button"
          data-test={"tab-" + id}
          disabled={busy}
          aria-pressed={page === id}
          onClick={() => select(id)}
        >
          <Icon />
          {p[id]}
          {id === "notifications" && unread > 0 && <small>{unread}</small>}
        </button>
      ))}
    </nav>
  );
}

export function Notifications({ app, view, busy, perform }: Props) {
  const { locale, t } = app;
  const p = t.planner;
  const rows = view.items
    .filter((v) => v.finished)
    .sort((a, b) => (b.finished ?? 0) - (a.finished ?? 0));
  if (!rows.length) return <div className="empty-work">{p.inboxEmpty}</div>;
  return (
    <div className="modal-body task-library stack">
      <div className="task-section">
        <h3>{p.notifications}</h3>
        <button
          className="secondary"
          data-test="read-all"
          disabled={busy || !rows.some((t) => t.unread)}
          onClick={() => void perform("read-all")}
        >
          <CheckCheck />
          {p.readAll}
        </button>
      </div>
      <div className="task-inbox">
        {(
          [
            [t.taskState.review, rows.filter((row) => row.status === "review")],
            [
              t.files.needsAttention,
              rows.filter((row) => row.status !== "review" && row.status !== "done"),
            ],
            [t.taskState.done, rows.filter((row) => row.status === "done")],
          ] as const
        ).map(
          ([label, items]) =>
            items.length > 0 && (
              <section key={label} className="notice-group">
                <h4>
                  {label} · {items.length}
                </h4>
                {items.map((item) => (
                  <button
                    className="task-notice"
                    data-test="task-notice"
                    disabled={busy}
                    key={item.id}
                    onClick={() => void perform("read", item.id)}
                  >
                    <span
                      className="task-dot"
                      data-unread={!!item.unread}
                      aria-label={item.unread ? p.unread : undefined}
                    />
                    <span>
                      <strong>{item.title}</strong>
                      <small>
                        {item.project} · {item.model}
                      </small>
                    </span>
                    <span>
                      <strong data-state={item.status}>
                        {t.taskState[item.status as keyof typeof t.taskState] ?? t.failed}
                      </strong>
                      <small>
                        {new Date(item.finished!).toLocaleString(locale, {
                          dateStyle: "medium",
                          timeStyle: "short",
                        })}
                      </small>
                    </span>
                  </button>
                ))}
              </section>
            ),
        )}
      </div>
    </div>
  );
}

function Remove({
  app,
  busy,
  template,
  remove,
}: {
  app: Workspace;
  busy: boolean;
  template?: boolean;
  remove: () => void;
}) {
  const [confirm, setConfirm] = useState(false);
  const p = app.t.planner;
  if (!confirm)
    return (
      <button
        disabled={busy}
        className="secondary"
        data-test="delete-entry"
        onClick={() => setConfirm(true)}
      >
        {p.remove}
      </button>
    );
  return (
    <div className="task-actions task-confirm">
      <span>{template ? p.removeTemplate : p.removeRoutine}</span>
      <button className="secondary" disabled={busy} onClick={() => setConfirm(false)}>
        {app.t.cancel}
      </button>
      <button className="danger" data-test="confirm-entry" disabled={busy} onClick={remove}>
        {p.remove}
      </button>
    </div>
  );
}

export function taskExamples(p: Workspace["t"]["planner"]): EditorSeed[] {
  return [
    { title: p.report, goal: p.reportGoal, schedule: ruleFor("weekdays") },
    { title: p.meetings, goal: p.meetingsGoal },
    { title: p.files, goal: p.filesGoal },
    {
      title: p.weeklyReport,
      goal: p.weeklyGoal,
      schedule: { ...ruleFor("weekly"), weekdays: [5], minute: 1020 },
    },
    { title: p.review, goal: p.reviewGoal },
  ];
}

export function Routines({ app, view, canCreate, busy, perform, edit, history }: Props) {
  const { t, locale } = app;
  const p = t.planner;
  const [phrase, setPhrase] = useState("");
  const time = (v: number, zone: string) =>
    new Date(v).toLocaleString(locale, { timeZone: zone, dateStyle: "medium", timeStyle: "short" });
  return (
    <div className="modal-body task-library stack">
      <form
        className="task-phrase"
        onSubmit={(e) => {
          e.preventDefault();
          const text = phrase.trim();
          if (!text) return;
          void app.parseTask("/schedule " + text).then((seed) => {
            if (seed) edit(seed);
          });
        }}
      >
        <label>
          {p.fromText}
          <input
            name="phrase"
            maxLength={16000}
            placeholder={p.example}
            value={phrase}
            onChange={(e) => setPhrase(e.target.value)}
          />
        </label>
        <button className="secondary" disabled={busy || !canCreate || !phrase.trim()}>
          {p.makeDraft}
        </button>
      </form>
      <p className="footnote">{canCreate ? p.useSentence : t.taskSetup}</p>
      {!view.routines.length && (
        <div className="routine-samples">
          <p>{p.noRoutines}</p>
          {taskExamples(p)
            .filter((item) => item.schedule)
            .map((seed) => (
              <button
                className="secondary"
                data-test="routine-example"
                key={seed.title}
                disabled={!canCreate || busy}
                onClick={() => edit(seed)}
              >
                <CalendarClock />
                {seed.title}
              </button>
            ))}
        </div>
      )}
      {view.routines.map((r) => {
        const act = (action: string) => perform("routine-" + action, r.id, r.version);
        const latest = view.items.find((v) => v.routineId === r.id);
        const running = !!latest && active(latest.status);
        const unavailable = !app.state.profiles.some((v) => v.id === r.provider);
        return (
          <article className="task-plan" key={r.id} data-test="routine-item">
            <div className="task-section">
              <h3>{r.title}</h3>
              <small data-test="plan-next">
                {r.paused ? p.paused : p.next + " · " + time(r.next, r.schedule.zone)}
              </small>
            </div>
            <p>
              {r.project} · {r.model}
              {r.runAfterQuit && <span data-test="routine-after-quit"> · {t.taskAfterQuit}</span>}
            </p>
            <div className="task-schedule">
              <CalendarClock />
              {describeSchedule(r.schedule, t, locale)} ·{" "}
              {r.schedule.skipMissed ? p.skip : p.catchUp}
            </div>
            {latest && (
              <p>
                {p.previous} · {time(latest.created, r.schedule.zone)} ·{" "}
                {t.taskState[latest.status as keyof typeof t.taskState] ?? t.failed}
              </p>
            )}
            {!!r.skipped && (
              <p>
                {p.skipped} · {time(r.skipped, r.schedule.zone)}
              </p>
            )}
            {unavailable ? (
              <p role="status">{t.taskReplaceModel}</p>
            ) : (
              r.error && <div className="error">{t.errors[errorKey(r.error)]}</div>
            )}
            <div className="task-actions">
              <button
                data-test="run-routine"
                className="secondary"
                disabled={busy || running || view.paused || unavailable}
                onClick={() => void act("run")}
              >
                <Play />
                {p.runNow}
              </button>
              <button
                data-test="toggle-routine"
                className="secondary"
                title={p.pauseHint}
                disabled={busy || (r.paused && (unavailable || running || view.paused))}
                onClick={() => void act(r.paused ? "resume" : "pause")}
              >
                {r.paused ? p.resume : p.pause}
              </button>
              <button
                data-test="edit-routine"
                className="secondary"
                disabled={busy || running}
                onClick={async () => {
                  const v = await act("open");
                  if (v) edit({ title: r.title, goal: v.goal, schedule: r.schedule, original: r });
                }}
              >
                {p.edit}
              </button>
              <button
                className="secondary"
                data-test="routine-history"
                disabled={busy}
                onClick={() => history(r.id)}
              >
                {p.runHistory}
              </button>
              <Remove
                app={app}
                key={r.version}
                busy={busy || running}
                remove={() => void act("delete")}
              />
            </div>
          </article>
        );
      })}
      <p className="footnote">{p.retention}</p>
    </div>
  );
}

export function Templates({ app, view, canCreate, busy, perform, edit }: Props) {
  const { t } = app,
    p = t.planner;
  const builtins = taskExamples(p);
  async function open(v: TaskTemplate, editing: boolean) {
    const result = await perform("template-open", v.id, v.version);
    if (result) edit({ title: v.title, goal: result.goal, template: editing ? v : undefined });
  }
  return (
    <div className="modal-body task-library stack">
      {!canCreate && <p>{t.taskSetup}</p>}
      {!!view.templates.length && (
        <>
          <h3>{p.myTemplates}</h3>
          {view.templates.map((v) => (
            <div className="task-section task-plan" key={v.id} data-test="saved-template">
              <strong>{v.title}</strong>
              <div className="task-actions">
                <button
                  className="secondary"
                  disabled={busy || !canCreate}
                  data-test="use-template"
                  onClick={() => void open(v, false)}
                >
                  {p.useTemplate}
                </button>
                <button
                  className="secondary"
                  disabled={busy}
                  data-test="edit-template"
                  onClick={() => void open(v, true)}
                >
                  {p.edit}
                </button>
                <Remove
                  key={v.version}
                  app={app}
                  busy={busy}
                  template
                  remove={() => void perform("template-delete", v.id, v.version)}
                />
              </div>
            </div>
          ))}
        </>
      )}
      <h3>{p.examples}</h3>
      <div className="template-grid">
        {builtins.map((seed) => (
          <button
            className="task-plan"
            data-test="use-example"
            key={seed.title}
            disabled={busy || !canCreate}
            onClick={() => edit(seed)}
          >
            <strong>{seed.title}</strong>
            <p>{seed.goal}</p>
            <small>{seed.schedule ? describeSchedule(seed.schedule, t, app.locale) : p.once}</small>
          </button>
        ))}
      </div>
    </div>
  );
}
