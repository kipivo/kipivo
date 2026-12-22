import { useTranslations } from "@kipivo/i18n/desktop";
import { CalendarClock, ListPlus } from "lucide-react";
import { useState, type FormEvent } from "react";
import { modelKey, providerName, selectModel } from "../../lib/agent.js";
import { Dialog } from "./dialog.js";
import { maxCriteriaLength, maxTaskGoal } from "./library.js";
import { newTask } from "./tasks.js";
import type { ChatController } from "./use-chat.js";

const team = ["implement", "review", "verify"] as const;
type Role = (typeof team)[number];
type Workflow = "single" | "team" | "checklist" | "summary";

export function TaskForm({ chat, close }: { chat: ChatController; close: () => void }) {
  const t = useTranslations("app");
  const [workflow, setWorkflow] = useState<Workflow>("single");
  const [role, setRole] = useState<Role>("implement");
  const [goal, setGoal] = useState("");
  const [criteria, setCriteria] = useState("");
  const [when, setWhen] = useState("");
  const [timer, setTimer] = useState(false);
  const [trigger, setTrigger] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const [owners, setOwners] = useState<Partial<Record<Role, string>>>({});
  const models = chat.catalog.models.filter((m) => m.kind !== "acp");
  const roles = workflow === "team" ? team : [role];
  const initial = chat.kind === "acp" ? models[0] : chat.selection.model;
  const owner = (role: Role) => owners[role] ?? (initial ? modelKey(initial) : "");
  const denied =
    chat.kind === "acp" ||
    ((timer || trigger || (role !== "implement" && workflow !== "team")) &&
      chat.access !== "readOnly");
  const disabled =
    chat.blocked ||
    chat.detached ||
    denied ||
    !goal.trim() ||
    roles.some((r) => !models.some((m) => modelKey(m) === owner(r)));
  function select(next: Workflow) {
    setWorkflow(next);
    setRole(next === "checklist" || next === "summary" ? "review" : "implement");
    if (next === "checklist" || next === "summary")
      setGoal(t(next === "summary" ? "tasks.summaryPrompt" : "tasks.checkPrompt"));
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    if (disabled) return;
    const due = timer ? Date.parse(when) : undefined;
    if (timer && (!due || due <= Date.now())) {
      setInvalid(true);
      return;
    }
    let after: string | undefined;
    const plan = roles.map((assignment, index) => {
      const model = models.find((m) => modelKey(m) === owner(assignment))!;
      const selection =
        owner(assignment) === modelKey(chat.selection.model) ? chat.selection : selectModel(model);
      const task = newTask({
        goal,
        criteria,
        role: assignment,
        after,
        due: index === 0 ? due : undefined,
        selection,
        afterTurn: trigger && index === 0 ? chat.work.desk.current.runs.length : undefined,
      });
      after = task.id;
      return {
        task,
        ticket: {
          selection,
          access: assignment === "implement" ? chat.access : ("readOnly" as const),
        },
      };
    });
    chat.enqueue(plan);
    close();
  }

  return (
    <Dialog title={t("tasks.start")} close={close}>
      <form className="flex min-h-0 flex-col" onSubmit={submit}>
        <div className="studio-body space-y-4 px-5 py-4">
          <label className="studio-field">
            {t("tasks.template")}
            <select
              className="studio-input"
              value={workflow}
              onChange={(e) => select(e.target.value as Workflow)}
            >
              {(["single", "team", "checklist", "summary"] as const).map((key) => (
                <option key={key} value={key}>
                  {t(`tasks.${key}`)}
                </option>
              ))}
            </select>
          </label>
          <label className="studio-field">
            {t("tasks.goal")}
            <textarea
              className="studio-input resize-y"
              data-initial
              required
              maxLength={maxTaskGoal}
              rows={3}
              value={goal}
              onChange={(e) => setGoal(e.target.value)}
            />
          </label>
          <label className="studio-field">
            {t("tasks.criteria")}
            <textarea
              className="studio-input resize-y"
              placeholder={t("tasks.criteriaHint")}
              maxLength={maxCriteriaLength}
              rows={2}
              value={criteria}
              onChange={(e) => setCriteria(e.target.value)}
            />
          </label>
          {workflow === "single" && (
            <label className="studio-field">
              {t("tasks.role")}
              <select
                className="studio-input"
                value={role}
                onChange={(e) => setRole(e.target.value as Role)}
              >
                {team.map((r) => (
                  <option key={r} value={r}>
                    {t(`tasks.${r}`)}
                  </option>
                ))}
              </select>
            </label>
          )}
          {roles.map((r) => (
            <label className="studio-field" key={r}>
              {workflow === "team" ? t(`tasks.${r}`) : t("tasks.model")}
              <select
                value={owner(r)}
                className="studio-input"
                onChange={(e) => setOwners({ ...owners, [r]: e.target.value })}
              >
                {models.map((m) => (
                  <option value={modelKey(m)} key={modelKey(m)}>
                    {m.name || m.kind} {providerName(m) && " · " + providerName(m)}
                  </option>
                ))}
              </select>
            </label>
          ))}
          {workflow === "team" && <p className="studio-note">{t("tasks.handoff")}</p>}
          <label className="flex items-center gap-2">
            <input
              className="accent-accent"
              type="checkbox"
              checked={timer}
              onChange={(e) => {
                setTimer(e.target.checked);
                setTrigger(false);
              }}
            />
            <CalendarClock size={15} />
            {t("tasks.timed")}
          </label>
          <label className="flex items-center gap-2">
            <input
              className="accent-accent"
              type="checkbox"
              checked={trigger}
              onChange={(e) => {
                setTrigger(e.target.checked);
                setTimer(false);
              }}
            />
            {t("tasks.afterReply")}
          </label>
          {trigger && <p className="studio-note">{t("tasks.scheduleHelp")}</p>}
          {timer && (
            <>
              <label className="studio-field">
                {t("tasks.when")}
                <input
                  type="datetime-local"
                  required
                  className="studio-input"
                  value={when}
                  onChange={(e) => {
                    setInvalid(false);
                    setWhen(e.target.value);
                  }}
                />
              </label>
              <p className="studio-note">{t("tasks.scheduleHelp")}</p>
              {invalid && (
                <p role="alert" className="studio-note text-accent">
                  {t("tasks.timerInvalid")}
                </p>
              )}
            </>
          )}
          {denied && (
            <p className="studio-note text-accent" role="alert">
              {t("tasks.reviewOnly")}
            </p>
          )}
          {!models.length && <p className="studio-note">{t("tasks.requiresLocal")}</p>}
        </div>
        <div className="flex justify-end gap-2 border-t border-line px-5 py-3">
          <button type="button" className="tool" onClick={close}>
            {t("studio.cancel")}
          </button>
          <button type="submit" className="studio-primary" disabled={disabled}>
            <ListPlus />
            {t("tasks.add")}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
