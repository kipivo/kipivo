import type { CoreRpcClient } from "@kipivo/client";
import type { Bot, Workflow, WorkflowInput } from "@kipivo/protocol/domain";
import { useTranslations } from "@kipivo/i18n/desktop";
import { Button } from "@kipivo/ui/web";
import { useEffect, useState } from "react";
import { botField as field } from "../bot/bot-settings";
import { JobForm } from "../bot/bot-jobs";

type Props = {
  rpc: CoreRpcClient;
  bot: Bot;
  job: (id: string) => void;
  run: (id: string) => void;
  report: Awaited<ReturnType<CoreRpcClient["assistant"]["report"]>>;
  enabled: boolean;
};
type Rows = Awaited<ReturnType<CoreRpcClient["assistant"]["recovery"]>>;
const panel = "space-y-3 rounded-lg border border-border p-4";
const row = "flex flex-wrap items-center gap-2";
const muted = "text-xs text-muted-foreground";

export function BotOperations({ rpc, bot, job, run, report, enabled }: Props) {
  const { sources } = report;
  const t = useTranslations();
  const api = rpc.assistant;
  const { workspaceId, id: botId } = bot;
  const scope = { workspaceId, botId };
  const [data, setData] = useState<{ rows: Rows; flows: Workflow[]; bots: Bot[] }>();
  const [editing, edit] = useState<WorkflowInput>();
  const [busy, wait] = useState(false);
  const [error, fail] = useState(false);
  const [revision, refresh] = useState(0);
  const [pending, setPending] = useState<string>();
  useEffect(() => {
    let live = true;
    fail(false);
    const input = { workspaceId, botId };
    Promise.all([api.recovery(input), api.workflows(input), rpc.bots.list({})]).then(
      ([rows, flows, bots]) => {
        if (live) setData({ rows, flows, bots: bots.filter((b) => !b.disabled) });
      },
      () => {
        if (live) fail(true);
      },
    );
    return () => {
      live = false;
    };
  }, [rpc, workspaceId, botId, revision, report]);
  async function perform(f: () => Promise<unknown>) {
    if (busy) return;
    wait(true);
    fail(false);
    try {
      await f();
      setPending(undefined);
      edit(undefined);
      refresh((v) => v + 1);
    } catch {
      fail(true);
    } finally {
      wait(false);
    }
  }
  const update = (patch: Partial<WorkflowInput>) => editing && edit({ ...editing, ...patch });
  return (
    <fieldset disabled={busy} className="min-w-0 space-y-4">
      {error && <p role="alert">{t("assistant.error")}</p>}
      {!editing && (
        <div className={row}>
          <Button
            size="sm"
            disabled={!data}
            onClick={() =>
              edit({
                ...scope,
                id: crypto.randomUUID(),
                version: 0,
                enabled: true,
                title: "",
                doneWhen: "",
                trigger: "manual",
                steps: [],
                parallelism: 2,
              })
            }
          >
            {t("assistant.ops.new")}
          </Button>
        </div>
      )}
      {data && editing ? (
        <section className={panel}>
          <p className="font-medium">{t("assistant.ops.stages")}</p>
          <p className={muted}>{t("assistant.ops.help")}</p>
          <label>
            {t("assistant.ops.trigger")}
            <select
              className={field}
              value={editing.trigger}
              onChange={(e) =>
                update({
                  trigger: e.target.value as WorkflowInput["trigger"],
                  projectId: undefined,
                  decision: undefined,
                  source: undefined,
                })
              }
            >
              <option value="manual">{t("assistant.ops.manual")}</option>
              {(
                [
                  "failure",
                  "approval",
                  "goal",
                  "routine",
                  "plugin",
                  "completed",
                  "check",
                  "inactive",
                ] as const
              ).map((k) => (
                <option value={k} key={k}>
                  {t(`assistant.kinds.${k}`)}
                </option>
              ))}
            </select>
          </label>
          {editing.trigger !== "manual" && (
            <>
              {!enabled && <p>{t("assistant.ops.disabled")}</p>}
              <div className="grid gap-2 sm:grid-cols-2">
                {editing.trigger === "plugin" ? (
                  <select
                    aria-label={t("assistant.ops.source")}
                    className={field}
                    value={editing.source ?? ""}
                    onChange={(e) => update({ source: e.target.value || undefined })}
                  >
                    <option value="">{t("assistant.ops.source")}</option>
                    {sources.map((s) => (
                      <option key={s}>{s}</option>
                    ))}
                  </select>
                ) : (
                  ["failure", "check", "approval", "completed"].includes(editing.trigger) && (
                    <select
                      aria-label={t("assistant.ops.all")}
                      className={field}
                      value={editing.projectId ?? ""}
                      onChange={(e) => update({ projectId: e.target.value || undefined })}
                    >
                      <option value="">{t("assistant.ops.all")}</option>
                      {bot.folders.map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.name}
                        </option>
                      ))}
                    </select>
                  )
                )}
                <select
                  aria-label={t("assistant.ops.any")}
                  className={field}
                  value={editing.decision ?? ""}
                  onChange={(e) =>
                    update({ decision: (e.target.value as WorkflowInput["decision"]) || undefined })
                  }
                >
                  <option value="">{t("assistant.ops.any")}</option>
                  {(["do", "wait", "ask_human", "record"] as const).map((k) => (
                    <option key={k} value={k}>
                      {t(`assistant.ops.decision.${k}`)}
                    </option>
                  ))}
                </select>
              </div>
            </>
          )}
          <JobForm
            key={editing.id}
            rpc={rpc}
            bot={bot}
            bots={data.bots}
            template={editing}
            busy={busy}
            cancel={() => edit(undefined)}
            save={(draft) =>
              void perform(() =>
                api.saveWorkflow({ ...editing, ...draft, enabled: true, confirm: true }),
              )
            }
          />
        </section>
      ) : (
        data && (
          <>
            <h3 className="font-semibold">{t("assistant.ops.templates")}</h3>
            {!data.flows.length && <p className={muted}>{t("assistant.ops.help")}</p>}
            {data.flows.map((flow) => {
              const target = {
                ...scope,
                id: flow.id,
                version: flow.version,
                confirm: true as const,
              };
              return (
                <section className={panel} key={flow.id}>
                  <div className={row}>
                    <strong>{flow.title}</strong> ·{" "}
                    {flow.trigger === "manual"
                      ? t("assistant.ops.manual")
                      : t(`assistant.kinds.${flow.trigger}`)}
                    {flow.source && " · " + flow.source}
                    {flow.projectId &&
                      " · " + bot.folders.find((f) => f.id === flow.projectId)?.name}
                    {flow.decision && " · " + t(`assistant.ops.decision.${flow.decision}`)}
                  </div>
                  <p className={muted}>
                    {flow.steps
                      .map(
                        (s) =>
                          s.id + " · " + (data.bots.find((b) => b.id === s.botId)?.name ?? "—"),
                      )
                      .join(" / ")}{" "}
                    → {flow.doneWhen}
                  </p>
                  {flow.blocked && <p role="alert">{t("assistant.ops.blocked")}</p>}
                  {flow.enabled && flow.trigger !== "manual" && !enabled && (
                    <p>{t("assistant.ops.disabled")}</p>
                  )}
                  <div className={row}>
                    <Button
                      size="sm"
                      disabled={!flow.enabled}
                      onClick={() =>
                        void perform(async () =>
                          job(
                            (await api.draftWorkflow({ ...target, requestId: crypto.randomUUID() }))
                              .jobId,
                          ),
                        )
                      }
                    >
                      {t("assistant.ops.draft")}
                    </Button>
                    {flow.lastJobId && (
                      <Button size="sm" variant="secondary" onClick={() => job(flow.lastJobId!)}>
                        {t("assistant.ops.last")}
                      </Button>
                    )}
                    <Button size="sm" variant="ghost" onClick={() => edit(flow)}>
                      {t("assistant.ops.edit")}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        void perform(() =>
                          api.saveWorkflow({ ...flow, enabled: !flow.enabled, confirm: true }),
                        )
                      }
                    >
                      {t(flow.enabled ? "assistant.ops.pause" : "assistant.ops.enable")}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        pending === flow.id
                          ? void perform(() => api.removeWorkflow(target))
                          : setPending(flow.id)
                      }
                    >
                      {t(
                        pending === flow.id
                          ? "assistant.ops.remove"
                          : "assistant.ops.deleteTemplate",
                      )}
                    </Button>
                  </div>
                </section>
              );
            })}
            <h3 className="font-semibold">{t("assistant.ops.recovery")}</h3>
            {!data.rows.length && <p className={muted}>{t("assistant.ops.none")}</p>}
            {data.rows.map((r) => (
              <section key={r.revision} className={panel}>
                <div className={row}>
                  <strong>{bot.folders.find((f) => f.id === r.projectId)?.name}</strong> · {r.model}{" "}
                  {r.endpoint} · {r.environment} · {new Date(r.updatedAt).toLocaleString()}
                  <span>{t(r.status === "failed" ? "recap.failed" : "recap.interrupted")}</span>
                  <Button size="sm" variant="ghost" onClick={() => run(r.runId)}>
                    {t("learning.view")}
                  </Button>
                </div>
                {r.blocked ? (
                  <p className={muted}>{t(`assistant.ops.reason.${r.blocked}`)}</p>
                ) : (
                  <form
                    className="space-y-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const checkpointId =
                        String(new FormData(e.currentTarget).get("checkpoint") ?? "") || undefined;
                      void perform(async () =>
                        run(
                          (
                            await api.recover({
                              ...scope,
                              runId: r.runId,
                              revision: r.revision,
                              checkpointId,
                              confirm: true,
                            })
                          ).runId,
                        ),
                      );
                    }}
                  >
                    {r.checkpoints.length > 0 && (
                      <select
                        name="checkpoint"
                        aria-label={t("assistant.ops.fork")}
                        className={field}
                      >
                        {r.checkpoints.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.label} · {c.sha.slice(0, 10)}
                          </option>
                        ))}
                      </select>
                    )}
                    <p className={muted}>{t("assistant.ops.warning")}</p>
                    <label className={row}>
                      <input required type="checkbox" />
                      {t("assistant.ops.confirm")}
                    </label>
                    <Button size="sm" type="submit">
                      {t(r.checkpoints.length ? "assistant.ops.fork" : "assistant.ops.retry")}
                    </Button>
                  </form>
                )}
              </section>
            ))}
          </>
        )
      )}
    </fieldset>
  );
}
