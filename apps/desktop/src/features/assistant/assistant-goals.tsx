import { useTranslations } from "@kipivo/i18n/desktop";
import { Button } from "@kipivo/ui/web";
import { botField as field } from "../bot/bot-settings";

import { panel, muted, row } from "./assistant-styles";
import type { BotAssistantPaneState } from "./use-bot-assistant";

export function AssistantGoals({
  panelData: { perform, api, scope, report },
  title,
  setTitle,
  criteria,
  setCriteria,
  rpc,
  bot,
  open,
  job,
  model,
  alive,
}: NonNullable<BotAssistantPaneState["goals"]>) {
  const t = useTranslations();
  return (
    <>
      <div className={row}>
        <input
          className={field}
          value={title}
          maxLength={160}
          placeholder={t("assistant.name")}
          onChange={(e) => setTitle(e.target.value)}
        />
        <input
          className={field}
          maxLength={240}
          value={criteria}
          onChange={(e) => setCriteria(e.target.value)}
          placeholder={t("assistant.criteria")}
        />
        <Button
          disabled={!title.trim()}
          onClick={() =>
            void perform(async () => {
              await rpc.goals.create({
                workspaceId: bot.workspaceId,
                title: title.trim(),
                doneWhen: criteria.trim() ? [criteria.trim()] : [],
              });
              setTitle("");
              setCriteria("");
              return api.report(scope);
            })
          }
        >
          {t("assistant.create")}
        </Button>
      </div>
      {report.goals.map((g) => (
        <section className={panel} key={g.id}>
          <strong>{g.title}</strong>
          <p className={muted}>
            {g.state} · {g.done}/{g.open + g.done} · {new Date(g.updatedAt).toLocaleString()}
          </p>
          {g.doneWhen.map((line, i) => (
            <p key={i}>
              {t("assistant.criteria")} · {line}
            </p>
          ))}
          {g.tasks.map((task) => (
            <label key={task.id} className={row}>
              <input
                type="checkbox"
                disabled={g.state !== "active"}
                checked={task.done}
                onChange={(e) => {
                  const done = e.target.checked;
                  void perform(() =>
                    api.task({
                      ...scope,
                      goalId: g.id,
                      taskId: task.id,
                      revision: task.revision,
                      done,
                      confirm: true,
                    }),
                  );
                }}
              />
              <span className={task.done ? "line-through" : ""}>{task.title}</span>{" "}
              {task.dueAt && new Date(task.dueAt).toLocaleString()}
            </label>
          ))}
          {!g.job && g.state === "active" && (
            <form
              className={row}
              onSubmit={(e) => {
                e.preventDefault();
                const form = e.currentTarget,
                  data = new FormData(form);
                const name = String(data.get("title") ?? "").trim(),
                  due = String(data.get("due") ?? "");
                if (name)
                  void perform(async () => {
                    await rpc.goals.addTask({
                      workspaceId: bot.workspaceId,
                      goalId: g.id,
                      worker: "human",
                      title: name,
                      dueAt: due ? new Date(due).toISOString() : null,
                    });
                    form.reset();
                    return api.report(scope);
                  });
              }}
            >
              <input
                className={field}
                required
                name="title"
                maxLength={240}
                placeholder={t("assistant.addTask")}
              />
              <input aria-label={t("assistant.due")} type="datetime-local" name="due" />
              <Button type="submit" variant="secondary" size="sm">
                {t("assistant.addTask")}
              </Button>
            </form>
          )}
          {g.progress.map((line, i) => (
            <p key={i} className="border-l-2 border-border pl-3">
              {line}
            </p>
          ))}
          <div className={row}>
            {g.threadId && (
              <Button size="sm" onClick={() => open(g.threadId!)}>
                {t("assistant.open")}
              </Button>
            )}
            {g.job ? (
              <Button variant="secondary" size="sm" onClick={() => job(g.id)}>
                {t("assistant.job")}
              </Button>
            ) : (
              <>
                {(["active", "paused", "completed"] as const)
                  .filter((s) => s !== g.state)
                  .map((state) => (
                    <Button
                      key={state}
                      size="sm"
                      variant="secondary"
                      onClick={() =>
                        void perform(() =>
                          api.goal({ ...scope, goalId: g.id, state, confirm: true }),
                        )
                      }
                    >
                      {t(
                        state === "active"
                          ? "assistant.resume"
                          : state === "paused"
                            ? "assistant.pause"
                            : "assistant.done",
                      )}
                    </Button>
                  ))}
              </>
            )}
          </div>
          {model && g.state === "active" && (
            <>
              <p className={muted}>
                {t("assistant.target")} {model.endpoint}
              </p>
              <Button
                size="sm"
                disabled={!model.ready}
                onClick={() =>
                  void perform(async () => {
                    const result = await api.advance({
                      ...scope,
                      goalId: g.id,
                      question: t("assistant.next"),
                      requestId: crypto.randomUUID(),
                      confirm: true,
                      modelRevision: model.revision,
                    });
                    if (alive.current) open(result.threadId);
                  })
                }
              >
                {t("assistant.ask")} · {model.name}
              </Button>
            </>
          )}
        </section>
      ))}
    </>
  );
}
