import { useEffect, type RefObject } from "react";
import { useTranslations } from "@kipivo/i18n/desktop";
import type { Bot, BotConfig } from "@kipivo/protocol/domain";
import type { BotPaneData, BotPaneStore } from "../../stores/bot-pane-store";
import { botRequestError } from "../../lib/bot-request-error";
import { forgetBotPreferences } from "../../lib/bot-drafts";
import { taskFolder } from "../../lib/bot-scope";
import { readSelection, type useBotConversation } from "./use-bot-conversation";
import type { BotPaneProps } from "./use-bot-pane";

type Options = Pick<BotPaneProps, "destination" | "rpc" | "onActivate" | "onRefresh"> &
  Pick<BotPaneData, "bot" | "bots" | "creating" | "proposal"> &
  Pick<ReturnType<typeof useBotConversation>, "switchTo" | "load"> & {
    pane: BotPaneStore;
    selectionKey: string;
    mounted: RefObject<boolean>;
    rebindFolders: (saved: Bot) => void;
    scope: { workspaceId: string; botId: string };
  };

export function useBotManagement({
  pane,
  destination,
  rpc,
  onActivate,
  onRefresh,
  bot,
  bots,
  creating,
  proposal,
  switchTo,
  load,
  selectionKey,
  mounted,
  rebindFolders,
  scope,
}: Options) {
  const t = useTranslations();
  const { setError, setTab, setGoalId, setDraft, setProjectIds, setSearch, setProposal } = pane;
  async function perform<T>(action: () => Promise<T>): Promise<T | undefined> {
    pane.begin();
    try {
      return await action();
    } catch (cause) {
      setError(botRequestError(cause) ?? "bot.error");
    } finally {
      pane.end();
    }
  }
  async function refresh() {
    const items = await rpc.bots.list({});
    pane.setBots(items);
    if (destination && !bot) {
      const targetBot = items.find(
        (item) => item.id === destination.botId && item.workspaceId === destination.workspaceId,
      );
      if (!targetBot || targetBot.disabled) throw new Error("BOT_DISABLED");
      if (
        destination.projectId &&
        !targetBot.folders.some((folder) => folder.id === destination.projectId)
      )
        throw new Error("BOT_FOLDER_INVALID");
      if (destination.runId) {
        const current = await rpc.runs.list({ workspaceId: targetBot.workspaceId });
        if (
          !current.some((r) => r.id === destination.runId && r.projectId === destination.projectId)
        )
          throw new Error("BOT_REQUEST_CONFLICT");
        if (mounted.current) onActivate(targetBot.workspaceId, destination.runId);
        return;
      }
      await load(targetBot, destination.threadId);
      if (destination.followRun && destination.projectId && destination.threadId) {
        const entry = await rpc.botWorkbench.result({
          workspaceId: targetBot.workspaceId,
          botId: targetBot.id,
          runId: destination.followRun,
        });
        if (entry.recovery.threadId !== destination.threadId) throw Error("BOT_REQUEST_CONFLICT");
        const projectId = destination.projectId;
        const runId = destination.followRun;
        const existing = readSelection(
          `${selectionKey}.${targetBot.id}.${destination.threadId}.draft`,
        );
        if (!existing) {
          setDraft(t("preview.resume", { run: runId }));
          setProjectIds([projectId]);
        }
      }
      if (destination.tab) setTab(destination.tab);
      if (destination.tab === "jobs") setGoalId(destination.goalId);
      return;
    }
    const id = bot?.id ?? readSelection(selectionKey);
    const found = items.find((item) => item.id === id);
    await load(found ?? items.find((item) => !item.disabled) ?? items[0]);
  }
  useEffect(() => {
    void perform(refresh);
  }, [rpc]);

  function updateBot(saved: Bot) {
    pane.updateBot(saved);
    rebindFolders(saved);
    if (!saved.folders.length) setSearch("");
    if (
      proposal &&
      (!taskFolder(saved, proposal.projectId) ||
        bot?.modelProfile !== saved.modelProfile ||
        bot?.environment !== saved.environment)
    )
      setProposal(undefined);
    onRefresh();
  }

  async function save(config: BotConfig) {
    if (creating) {
      const next = await rpc.bots.create(config);
      pane.setBots((prev) => [next, ...prev]);
      switchTo(next, []);
    } else {
      updateBot(await rpc.bots.update({ ...scope, ...config, expectedSkills: bot?.skills }));
      setTab("chat");
    }
  }

  async function changed(next?: Bot) {
    if (!bot) return;
    if (!next) {
      try {
        forgetBotPreferences(localStorage, selectionKey, bot.id);
      } catch {
        /* Local state may be unavailable. */
      }
      const rest = bots.filter((item) => item.id !== bot.id);
      pane.setBots(rest);
      switchTo(undefined, []);
      await load(rest.find((item) => !item.disabled) ?? rest[0]);
      return;
    }
    pane.setBots((prev) => [next, ...prev.filter((item) => item.id !== next.id)]);
    await load(next);
  }

  return { perform, refresh, updateBot, save, changed };
}
