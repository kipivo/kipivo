import { useEffect, useState } from "react";
import { useTranslations } from "@kipivo/i18n/desktop";
import type { Bot } from "@kipivo/protocol/domain";
import type { CoreRpcClient } from "@kipivo/client";
import { Button } from "@kipivo/ui/web";
import { taskFolder, selectedFolders } from "../../lib/bot-scope";
import { ExecutorPicker, type Selection } from "../assistant/executor-picker";
import { botField as field } from "./bot-settings";

export type TaskProposal = { turnId: string; prompt: string; projectId: string };
type Props = {
  bot: Bot;
  proposal: TaskProposal;
  setProposal: (proposal?: TaskProposal) => void;
  profile?: { modelRevision?: string; hasApiKey: boolean };
  rpc: CoreRpcClient;
  busy: boolean;
  onRun: (id: string) => void;
  onStarted: (turnId: string, runId: string) => void;
  perform: (action: () => Promise<void>) => Promise<unknown>;
};

export function BotTaskConfirmation({
  bot,
  proposal,
  setProposal,
  profile,
  rpc,
  busy,
  onRun,
  onStarted,
  perform,
}: Props) {
  const t = useTranslations();
  const scope = { workspaceId: bot.workspaceId, botId: bot.id };
  const writable = selectedFolders(bot).filter((item) => item.access === "write");
  const target = taskFolder(bot, proposal.projectId);
  const [selectedExecutor, selectExecutor] = useState<Selection>();
  const executorKey = JSON.stringify([bot.id, proposal.turnId, target?.id, bot.environment]);
  const executor = selectedExecutor?.key === executorKey ? selectedExecutor : undefined;
  useEffect(() => {
    selectExecutor(undefined);
  }, [executorKey]);
  async function execute() {
    if (!target || (!executor && !profile?.hasApiKey)) return;
    const { runId } = executor
      ? await rpc.assistant.execute({
          ...scope,
          ...proposal,
          executor: executor.executor,
          revision: executor.revision,
          resume: executor.resume,
          environment: bot.environment,
          confirm: true,
        })
      : await rpc.bots.execute({
          ...scope,
          ...proposal,
          modelProfile: bot.modelProfile,
          environment: bot.environment,
          confirm: true,
        });

    setProposal(undefined);
    onStarted(proposal.turnId, runId);
  }
  return (
    <div className="space-y-2 rounded-lg border border-border p-3 text-sm">
      <strong>{t("bot.confirm")}</strong>
      <label>
        <span className="sr-only">{t("bot.target")}</span>
        <select
          required
          className={field}
          disabled={busy}
          value={target?.id ?? ""}
          onChange={(event) => setProposal({ ...proposal, projectId: event.target.value })}
        >
          <option disabled value="">
            {t("bot.target")}
          </option>
          {writable.map((folder) => (
            <option key={folder.id} value={folder.id}>
              {folder.name} · {folder.rootPath}
            </option>
          ))}
        </select>
      </label>
      <p className="break-all">
        {target?.rootPath} · {executor?.executor ?? bot.modelProfile} ·{" "}
        {t(`bot.${bot.environment}`)}
      </p>
      {target && (
        <ExecutorPicker
          run={onRun}
          key={executorKey}
          modelRevision={profile?.modelRevision}
          rpc={rpc}
          bot={bot}
          projectId={target.id}
          turnId={proposal.turnId}
          value={executor}
          onChange={selectExecutor}
        />
      )}
      {target?.kind === "directory" && (
        <p role="alert" className="text-destructive">
          {t("bot.directoryWarning")}
        </p>
      )}
      {bot.environment === "remote" && (
        <p role="alert" className="text-destructive">
          {t("bot.remoteWarning")}
        </p>
      )}
      <p className="text-xs text-muted-foreground">{t("bot.scope")}</p>
      <textarea
        className={field}
        rows={3}
        maxLength={8000}
        value={proposal.prompt}
        onChange={(e) => setProposal({ ...proposal, prompt: e.target.value })}
      />
      <div className="flex gap-2">
        <Button
          disabled={
            busy || !target || (!executor && !profile?.hasApiKey) || !proposal.prompt.trim()
          }
          onClick={() => void perform(execute)}
        >
          {t("bot.execute")}
        </Button>
        <Button variant="ghost" disabled={busy} onClick={() => setProposal(undefined)}>
          {t("common.cancel")}
        </Button>
      </div>
    </div>
  );
}
