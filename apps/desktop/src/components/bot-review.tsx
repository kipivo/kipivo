import type { CoreRpcClient } from "@kipivo/client";
import { useTranslations } from "@kipivo/i18n/desktop";
import type { Bot, BotReview, BotRepeatDraft, BotThread } from "@kipivo/protocol/domain";
import { Button } from "@kipivo/ui/web";
import { useEffect, useState } from "react";
import { BotGuides } from "./bot-guides";
import { BotAutomationDraft } from "./bot-automations";
import { botField } from "./bot-settings";

type Props = {
  rpc: CoreRpcClient;
  bot: Bot;
  busy: boolean;
  perform: (action: () => Promise<void>) => Promise<void>;
  folder: (id: string) => string;
  onRun: (id: string) => void;
  onSkill: (name: string) => void;
  onAutomations: () => void;
};
export function BotReviewPanel({
  rpc,
  bot,
  busy,
  perform,
  folder,
  onRun,
  onSkill,
  onAutomations,
}: Props) {
  const t = useTranslations();
  const [project, setProject] = useState("");
  const [revision, setRevision] = useState(0);
  const [failed, setFailed] = useState(false);
  const [report, setReport] = useState<BotReview>();
  const [proposal, setProposal] = useState<{
    source: BotRepeatDraft;
    thread: BotThread;
    runId: string;
  }>();
  const scope = { workspaceId: bot.workspaceId, botId: bot.id };
  useEffect(() => {
    let live = true;
    setFailed(false);
    setReport(undefined);
    void rpc.botLibrary
      .review({ workspaceId: bot.workspaceId, botId: bot.id, projectId: project || undefined })
      .then(
        (value) => {
          if (live) setReport(value);
        },
        () => {
          if (live) setFailed(true);
        },
      );
    return () => {
      live = false;
    };
  }, [rpc, bot.id, bot.workspaceId, project, revision]);
  function evidence(runs: BotReview["issues"][number]["runs"]) {
    return (
      <details className="text-xs">
        <summary className="cursor-pointer text-muted-foreground">
          {t("recap.history", {
            count: runs.length,
            date: new Date(runs[0]!.updatedAt).toLocaleString(),
          })}
        </summary>
        <ul className="max-h-44 overflow-auto">
          {runs.map((run) => (
            <li key={run.runId} className="flex flex-wrap items-center gap-2 py-1">
              <span className="grow break-all">
                {new Date(run.updatedAt).toLocaleString()} · {run.runId}
              </span>
              <Button
                size="sm"
                disabled={busy}
                variant="secondary"
                onClick={() => onRun(run.runId)}
              >
                {t("learning.view")}
              </Button>
            </li>
          ))}
        </ul>
      </details>
    );
  }
  if (proposal)
    return (
      <section className="space-y-3">
        <h2 className="font-semibold">{t("recap.prepare")}</h2>
        <p className="text-xs text-muted-foreground">{t("recap.draftHint")}</p>
        <BotAutomationDraft
          source={proposal.source}
          threads={[proposal.thread]}
          rpc={rpc}
          bot={bot}
          busy={busy}
          cancel={() => setProposal(undefined)}
          save={(input) =>
            void perform(async () => {
              await rpc.botAutomations.create({ ...input, fromRunId: proposal.runId });
              onAutomations();
            })
          }
        />
      </section>
    );
  return (
    <section className="space-y-4">
      <div className="flex items-center gap-2">
        <select
          className={botField}
          aria-label={t("library.memoryFilter")}
          value={project}
          disabled={busy}
          onChange={(e) => setProject(e.target.value)}
        >
          <option value="">{t("library.everyScope")}</option>
          {bot.folders.map((f) => (
            <option key={f.id} value={f.id}>
              {folder(f.id)}
            </option>
          ))}
        </select>
        <Button
          size="sm"
          variant="secondary"
          disabled={busy}
          onClick={() => setRevision((x) => x + 1)}
        >
          {t("learning.refresh")}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">{t("recap.help")}</p>
      {!report ? (
        <p role="status">{t(failed ? "bot.error" : "bot.syncing")}</p>
      ) : !report.total ? (
        <p>{t("recap.empty")}</p>
      ) : (
        <>
          <dl className="grid grid-cols-3 gap-2 rounded-lg bg-muted p-3">
            {(
              [
                ["runs", report.total],
                ["attention", report.total - report.successful],
                ["patterns", report.repeats.length],
              ] as const
            ).map(([label, count]) => (
              <div key={label}>
                <dt className="text-xs text-muted-foreground">{t(`recap.${label}`)}</dt>
                <dd className="text-xl font-semibold tabular-nums">{count}</dd>
              </div>
            ))}
          </dl>
          <h2 className="font-semibold">{t("recap.attention")}</h2>
          {!report.issues.length && <p className="text-muted-foreground">{t("recap.clean")}</p>}
          {report.issues.map((item) => (
            <article
              className="space-y-2 break-words border-b border-border pb-3"
              key={item.runs[0]!.runId}
            >
              <strong>
                {folder(item.projectId)} · {t(`recap.${item.reason}`)}
              </strong>
              <p>{t(`recap.fix_${item.reason}`)}</p>
              {evidence(item.runs)}
              <Lesson
                key={item.reason}
                item={item}
                rpc={rpc}
                bot={bot}
                busy={busy}
                perform={perform}
              />
            </article>
          ))}
          <h2 className="font-semibold">{t("recap.patterns")}</h2>
          <p className="text-xs text-muted-foreground">{t("recap.match")}</p>
          {!report.repeats.length && <p className="text-muted-foreground">{t("recap.none")}</p>}
          {report.repeats.map((item) => {
            const runId = item.runs[0]!.runId;
            return (
              <article
                className="space-y-3 break-words rounded-lg border border-border p-3"
                key={runId}
              >
                <strong>
                  {folder(item.projectId)} ·{" "}
                  {t("recap.results", {
                    total: item.runs.length,
                    success: item.successful,
                  })}{" "}
                  ·{" "}
                  {item.checksPassed + item.checksFailed
                    ? t("recap.checks", { passed: item.checksPassed, failed: item.checksFailed })
                    : t("learning.unknown")}
                </strong>
                {evidence(item.runs)}
                {!!item.skills.length && (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs text-muted-foreground">{t("recap.skills")}</span>
                    {item.skills.map((name) => (
                      <Button
                        key={name}
                        size="sm"
                        disabled={busy}
                        variant="secondary"
                        onClick={() => onSkill(name)}
                      >
                        {name}
                      </Button>
                    ))}
                  </div>
                )}
                {item.automation === "ready" ? (
                  <Button
                    size="sm"
                    disabled={busy}
                    onClick={() =>
                      void perform(async () => {
                        const source = await rpc.botLibrary.repeatDraft({
                          ...scope,
                          projectId: item.projectId,
                          runId,
                        });
                        const thread = (await rpc.botLibrary.threads(scope)).find(
                          (thread) => thread.threadId === source.threadId,
                        );
                        if (!thread) throw new Error("BOT_REPEAT_STALE");
                        setProposal({ source, thread, runId });
                      })
                    }
                  >
                    {t("recap.prepare")}
                  </Button>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    {t(`recap.block_${item.automation}`)}
                  </p>
                )}
              </article>
            );
          })}
          <BotGuides
            key={project}
            folder={folder}
            rpc={rpc}
            bot={bot}
            report={report}
            project={project}
            busy={busy}
            perform={perform}
          />
        </>
      )}
    </section>
  );
}

function Lesson({
  item,
  rpc,
  bot,
  busy,
  perform,
}: Pick<Props, "rpc" | "bot" | "busy" | "perform"> & { item: BotReview["issues"][number] }) {
  const t = useTranslations();
  const [saved, setSaved] = useState(false);
  const [text, setText] = useState(t(`assistant.ops.lessons.${item.reason}`));
  return (
    <details className="space-y-2">
      <summary className="cursor-pointer text-sm font-medium">
        {t("assistant.ops.improve", { count: item.runs.length })}
      </summary>
      <p className="text-xs text-muted-foreground">{t("assistant.ops.lessonHelp")}</p>
      <textarea
        className={botField}
        rows={2}
        maxLength={500}
        value={text}
        disabled={saved || busy}
        onChange={(e) => setText(e.target.value)}
      />
      <Button
        size="sm"
        disabled={saved || busy || !text.trim()}
        onClick={() =>
          void perform(async () => {
            await rpc.assistant.learn({
              workspaceId: bot.workspaceId,
              botId: bot.id,
              action: "save",
              scope: "project",
              projectId: item.projectId,
              key: "review-" + item.reason,
              text,
              days: 90,
              confirm: true,
            });
            setSaved(true);
          })
        }
      >
        {t(saved ? "assistant.ops.saved" : "assistant.ops.remember")}
      </Button>
    </details>
  );
}
