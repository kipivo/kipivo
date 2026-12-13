import type { CoreRpcClient } from "@kipivo/client";
import { useTranslations } from "@kipivo/i18n/desktop";
import type { Bot, BotGuide, BotReview } from "@kipivo/protocol/domain";
import { Button } from "@kipivo/ui/web";
import { useEffect, useState } from "react";
import { botField } from "./bot-settings";
export function BotGuides({
  rpc,
  bot,
  project,
  report,
  folder,
  busy,
  perform,
}: {
  rpc: CoreRpcClient;
  bot: Bot;
  project: string;
  report: BotReview;
  folder: (id: string) => string;
  busy: boolean;
  perform: (fn: () => Promise<void>) => Promise<void>;
}) {
  const t = useTranslations();
  const [list, setList] = useState<BotGuide[]>();
  const [draft, setDraft] = useState<BotGuide>();
  const [remove, setRemove] = useState<string>();
  const [error, setError] = useState(false);
  const scope = { workspaceId: bot.workspaceId, botId: bot.id };
  const api = rpc.botStudio;
  useEffect(() => {
    let live = true;
    void rpc.botStudio.guides({ workspaceId: bot.workspaceId, botId: bot.id }).then(
      (items) => {
        if (live) setList(items);
      },
      () => {
        if (live) setError(true);
      },
    );
    return () => {
      live = false;
    };
  }, [rpc, bot.id, bot.workspaceId]);
  function change(fn: () => Promise<unknown>) {
    void perform(async () => {
      setError(false);
      try {
        await fn();
        setDraft(undefined);
        setRemove(undefined);
        setList(await api.guides(scope));
      } catch {
        setError(true);
      }
    });
  }
  const candidates = report.repeats.filter(
    (r) =>
      r.successful === r.runs.length &&
      r.automation !== "restricted" &&
      !list?.some((i) => r.runs.some((run) => run.runId === i.sourceRunId)),
  );
  const visible = list?.filter((g) => !project || g.projectId === project);
  if (!error && !visible?.length && !candidates.length) return null;
  return (
    <section className="space-y-2 border-t border-border pt-3">
      <h3 className="font-semibold">{t("studio.guides")}</h3>
      <p className="text-xs text-muted-foreground">{t("studio.guideHelp")}</p>
      {error && <p role="alert">{t("studio.guideError")}</p>}
      {draft ? (
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            change(() =>
              api.saveGuide({
                ...scope,
                projectId: draft.projectId,
                sourceRunId: draft.sourceRunId,
                title: draft.title,
                body: draft.body,
                enabled: draft.enabled,
                confirm: true,
                edit: draft.id ? { id: draft.id, version: draft.version } : undefined,
              }),
            );
          }}
        >
          <p className="break-all">
            {folder(draft.projectId)} · {draft.sourceRunId}
          </p>
          <input
            className={botField}
            placeholder={t("studio.guideTitle")}
            aria-label={t("studio.guideTitle")}
            value={draft.title}
            required
            maxLength={72}
            onChange={(e) => setDraft({ ...draft, title: e.target.value })}
          />
          <textarea
            rows={4}
            className={botField}
            placeholder={t("studio.guideText")}
            aria-label={t("studio.guideText")}
            required
            maxLength={1024}
            value={draft.body}
            onChange={(e) => setDraft({ ...draft, body: e.target.value })}
          />
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={draft.enabled}
              onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })}
            />
            {t("studio.enabled")}
          </label>
          <Button size="sm" disabled={busy} type="submit">
            {t("studio.confirm")}
          </Button>
          <Button
            size="sm"
            disabled={busy}
            type="button"
            variant="ghost"
            onClick={() => setDraft(undefined)}
          >
            {t("common.cancel")}
          </Button>
        </form>
      ) : (
        <>
          {visible?.map((g) => (
            <article key={g.id} className="space-y-1 break-words rounded-lg bg-muted p-3">
              <strong>
                {folder(g.projectId)} · {g.title} ·{" "}
                {t(g.enabled ? "studio.active" : "studio.inactive")}
              </strong>
              <p className="whitespace-pre-wrap">{g.body}</p>
              <Button
                size="sm"
                disabled={busy}
                variant="secondary"
                onClick={() => {
                  setRemove(undefined);
                  setDraft(g);
                }}
              >
                {t("library.edit")}
              </Button>
              <Button
                size="sm"
                disabled={busy}
                variant="ghost"
                onClick={() =>
                  remove !== g.id
                    ? setRemove(g.id)
                    : change(() =>
                        api.removeGuide({ ...scope, id: g.id, version: g.version, confirm: true }),
                      )
                }
              >
                {t(remove === g.id ? "studio.delete" : "library.delete")}
              </Button>
              {remove === g.id && (
                <Button variant="ghost" size="sm" onClick={() => setRemove(undefined)}>
                  {t("common.cancel")}
                </Button>
              )}
            </article>
          ))}
          {candidates.map((item) => {
            const runId = item.runs[0]!.runId;
            return (
              <div className="flex flex-wrap items-center gap-2" key={runId}>
                <p className="grow break-all text-xs">
                  {folder(item.projectId)} · {runId}
                </p>
                <Button
                  size="sm"
                  disabled={busy || !list}
                  variant="secondary"
                  onClick={() =>
                    void perform(async () => {
                      const body = await api.guideDraft({
                        ...scope,
                        projectId: item.projectId,
                        runId,
                      });
                      setDraft({
                        id: "",
                        projectId: item.projectId,
                        sourceRunId: runId,
                        title: "",
                        body,
                        version: 0,
                        enabled: false,
                      });
                    })
                  }
                >
                  {t("studio.create")}
                </Button>
              </div>
            );
          })}
        </>
      )}
    </section>
  );
}
