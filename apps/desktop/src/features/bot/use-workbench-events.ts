import type { useBotActivity } from "./use-bot-activity";
import type { CoreRpcClient } from "@kipivo/client";
import { useTranslations } from "@kipivo/i18n/desktop";
import type { BotDeskEvent, RunStatus, BotJob } from "@kipivo/protocol/domain";
import type { BotDestination } from "./bot-quick-access";
import { sections, taskBrief } from "../../lib/bot-workbench";
import { useState } from "react";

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
  const [tab, setTab] = useState<"today" | "results" | "health" | "center">("today");
  const [bot, setBot] = useState("");
  const [query, setQuery] = useState("");
  const [selection, setSelection] = useState<string>();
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
      switchTab("results");
      setSelection(item.id);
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

  function switchTab(next: typeof tab) {
    setQuery("");
    setTab(next);
  }
  const view = { tab, active, open, label, status };
  const search = { query, setQuery };
  return {
    navigation: { tab, switchTab, showCenter: () => setTab("center"), bot, setBot, selected },
    today: { view, focus, rows, switchTab },
    center: { view, search, brief, matches },
    results: { view, search, results },
  };
}
export type WorkbenchEvents = ReturnType<typeof useWorkbenchEvents>;
