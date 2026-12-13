import type { useBotActivity } from "./use-bot-activity";
import type { CoreRpcClient } from "@kipivo/client";
import { useTranslations } from "@kipivo/i18n/desktop";
import type { BotDeskEvent, RunStatus, BotJob } from "@kipivo/protocol/domain";
import type { BotDestination } from "../../lib/bot-types";
import { sections, taskBrief } from "../../lib/bot-workbench";
import { useState } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";

type WorkbenchTab = "today" | "results" | "health" | "center";
function createWorkbenchStore() {
  const store = createStore<{
    tab: WorkbenchTab;
    bot: string;
    query: string;
    selection?: string;
  }>()(() => ({ tab: "today", bot: "", query: "" }));
  const set = store.setState;
  return {
    store,
    switchTab: (tab: WorkbenchTab) => set({ tab, query: "" }),
    showCenter: () => set({ tab: "center" }),
    openResult: (selection: string) => set({ tab: "results", query: "", selection }),
    setBot: (bot: string) => set({ bot }),
    setQuery: (query: string) => set({ query }),
  };
}

export type WorkbenchProps = {
  activity: ReturnType<typeof useBotActivity>;
  rpc: CoreRpcClient;
  userId: string;
  onOpen: (link: BotDestination) => void;
  onRun: (workspaceId: string, runId: string) => void;
  onChat: () => void;
  onSettings: () => void;
  onBots: () => void;
  onReconnect: () => void;
};

export function useWorkbenchEvents({
  activity: { data },
  onOpen,
  onRun,
}: Pick<WorkbenchProps, "activity" | "onOpen" | "onRun">) {
  const t = useTranslations();
  const [{ store, switchTab, showCenter, openResult, setBot, setQuery }] =
    useState(createWorkbenchStore);
  const { tab, bot, query, selection } = useStore(store);
  const selected = data?.bots.find((b) => b.botId === bot);
  const focus = selected ?? (data?.bots.length === 1 ? data.bots[0] : undefined);
  const filtered = data?.events.filter((e) => !bot || e.botId === bot) ?? [];
  const rows = sections(filtered);
  const brief = taskBrief(filtered);
  const owners = new Map(data?.bots.map((owner) => [owner.botId, owner]));
  const label = (item: BotDeskEvent) => {
    const owner = owners.get(item.botId);
    return [owner?.name, owner?.folders.find((f) => f.id === item.projectId)?.name]
      .filter(Boolean)
      .join(" / ");
  };

  const status = (item: BotDeskEvent) => {
    if (item.kind === "run")
      return item.state === "denied" ? t("desk.denied") : t(`status.${item.state as RunStatus}`);
    if (item.kind === "jobs") return t(`jobs.status.${item.state as BotJob["status"]}`);
    return t(`desk.${item.kind}`);
  };
  const needle = query.trim().toLowerCase();
  function matches(item: BotDeskEvent) {
    if (!needle) return true;
    const fields =
      tab === "results"
        ? [item.title, item.id, label(item), status(item)]
        : [item.id, item.title, status(item), label(item)];
    return fields.join(" ").toLowerCase().includes(needle);
  }
  const results = rows.results.filter(matches);
  const active = results.find((e) => e.id === selection) ?? results[0];
  const open = (item: BotDeskEvent) => {
    if (item.kind === "run" && !item.active) {
      openResult(item.id);
      return;
    }
    if (item.runId) {
      onRun(item.workspaceId, item.runId);
      return;
    }
    onOpen({
      id: crypto.randomUUID(),
      workspaceId: item.workspaceId,
      botId: item.botId,
      projectId: item.projectId,
      threadId: item.threadId,
      goalId: item.kind === "jobs" ? item.id : undefined,
      tab:
        item.kind === "report"
          ? "plans"
          : item.kind === "run" || item.kind === "approval"
            ? undefined
            : item.kind,
    });
  };

  const view = { tab, active, open, label, status };
  const search = { query, setQuery };
  return {
    navigation: { tab, switchTab, showCenter, bot, setBot, selected },
    today: { view, focus, rows, switchTab },
    center: { view, search, brief, matches },
    results: { view, search, results },
  };
}
export type WorkbenchEvents = ReturnType<typeof useWorkbenchEvents>;
