import { useShallow } from "zustand/react/shallow";
import { useBotManagement } from "./use-bot-management";
import { useBotConversation } from "./use-bot-conversation";
import { createBotPaneStore } from "../../stores/bot-pane-store";
import { useStore } from "zustand";
import type { SendDirective } from "./bot-actions";
import { useBotDelivery } from "./use-bot-delivery";
import { useBotDraft } from "./use-bot-draft";

import { botSelectionKey } from "../../lib/bot-drafts";
import type { StreamStore } from "../../stores/stream-store";
import type { BotDestination } from "../../lib/bot-types";
import type { CoreRpcClient } from "@kipivo/client";
import { useTranslations } from "@kipivo/i18n/desktop";
import { selectedFolders } from "../../lib/bot-scope";
import type { Approval, Run } from "@kipivo/protocol/domain";
import { useEffect, useMemo, useRef, useState } from "react";

export type BotPaneProps = {
  rpc: CoreRpcClient;
  destination?: BotDestination;
  userId: string;
  onActivate: (workspaceId: string, runId?: string) => void;
  profiles: Profiles;
  runs: Run[];
  stream: StreamStore;
  approvals: Approval[];
  onRespond: (approval: Approval, decision: "allow" | "deny") => Promise<void>;
  onSteer: SendDirective;
  onCancelRun: (run: Pick<Run, "id" | "version">) => Promise<void>;
  onVisibleRuns: (ids: ReadonlySet<string>) => void;
  onRefresh: () => void;
  onRun: (runId: string) => void;
  onSettings: () => void;
};
interface BotControls extends Pick<BotPaneProps, "rpc" | "onRefresh"> {
  busy: boolean;
  perform: <T>(action: () => Promise<T>) => Promise<T | undefined>;
}
type Profiles = Awaited<ReturnType<CoreRpcClient["providers"]["list"]>>;

export function useBotPane({
  destination,
  rpc,
  userId,
  onActivate,
  profiles,
  runs,
  stream,
  approvals,
  onRespond,
  onCancelRun,
  onSteer,
  onVisibleRuns,
  onRefresh,
  onRun,
  onSettings,
}: BotPaneProps) {
  const t = useTranslations();
  const [pane] = useState(() => createBotPaneStore(destination?.assistantEventId));
  const {
    bots,
    bot,
    creating,
    goalId,
    assistantEvent,
    tab,
    browserUrl,
    search,
    attachments,
    smart,
    proposal,
    busy,
    error,
    thread,
    threads,
    turns,
    more,
    hasDraft,
    choice,
    projectIds,
  } = useStore(
    pane.store,
    useShallow(({ draft, ...rest }) => ({ ...rest, hasDraft: !!draft })),
  );
  const selectionKey = botSelectionKey(userId);
  const delivery = useBotDelivery(rpc, selectionKey);
  const { pending, follow, progress, retry } = delivery;
  const composer = useRef<HTMLTextAreaElement>(null);
  const focusOnOpen = useRef(!!destination && !destination.runId && !destination.threadId);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (focusOnOpen.current && !busy && composer.current) {
      focusOnOpen.current = false;
      composer.current.focus();
    }
  }, [busy, bot?.id]);

  const { switchTo, load, older } = useBotConversation(rpc, selectionKey, {
    pane,
    onSwitch(next, focus) {
      if (!mounted.current) return;
      delivery.reset();
      if (next) onActivate(next.workspaceId);
      if (focus) focusOnOpen.current = true;
    },
  });

  const last = turns.at(-1);
  const workspaceId = bot?.workspaceId ?? "";
  const profile = profiles.find((p) => p.name === bot?.modelProfile);
  const models = profiles
    .filter((p) => p.hasApiKey)
    .map((p) => ({
      name: p.name,
      modelId: p.modelId,
      modelRevision: p.modelRevision,
      origin: p.baseUrl ? new URL(p.baseUrl).origin : p.provider,
    }));
  const { persistence, draftKey, rebindFolders, selection, chat } = useBotDraft({
    userKey: selectionKey,
    bot,
    thread,
    models,
    hasDraft,
    choice,
    projectIds,
    pane,
  });
  const included = bot ? selectedFolders(bot, projectIds) : [];
  const scope = { workspaceId, botId: bot?.id ?? "" };
  const linked = useMemo(
    () =>
      new Set(
        creating || tab !== "chat" ? [] : turns.flatMap((turn) => (turn.runId ? [turn.runId] : [])),
      ),
    [turns, creating, tab],
  );

  useEffect(() => {
    onVisibleRuns(linked);
    return () => onVisibleRuns(new Set());
  }, [linked, onVisibleRuns]);

  const { perform, refresh, updateBot, save, changed } = useBotManagement({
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
  });
  function openThread(id: string) {
    if (bot) void perform(() => load(bot, id));
  }
  function suggest(prompt: string, projectId: string) {
    if (!bot || busy || pending || proposal || follow.text) return;
    delivery.discard(bot.id, thread);
    pane.suggest(prompt, projectId);
    composer.current?.focus();
  }
  const reportActions = {
    rpc,
    threadId: thread,
    onThread: openThread,
    onTask: busy || pending || proposal || follow.text ? undefined : suggest,
    onRun,
  };
  const controls: BotControls = { perform, busy, rpc, onRefresh };
  const chatProps = {
    controls,
    pane,
    proposal,
    profile,
    onRun,
    included,
    search,
    smart,
    attachments,
    models,
    composer,
    thread,
    turns,
    pending,
    draftKey,
  };
  return {
    error,
    t,
    creating,
    rpc,
    profiles,
    busy,
    perform,
    save,
    onSettings,
    bot,
    changed,
    profile,
    tab,
    updateBot,
    onRun,
    threads,
    thread,
    goalId,
    bots,
    load,
    scope,
    userId,
    browserUrl,
    hasDraft,
    attachments,
    proposal,
    destination,
    assistantEvent,
    follow,
    reportActions,
    included,
    persistence,
    pane,
    sidebar: {
      pane,
      controls,
      refresh,
      bots,
      creating,
      bot,
      load,
      switchTo,
      threads,
      thread,
      openThread,
    },
    conversation: bot
      ? {
          ...chatProps,
          bot,
          last,
          more,
          older,
          userId,
          runs,
          approvals,
          stream,
          onSteer,
          onCancelRun,
          onRespond,
          bots,
          load,
          progress,
          reportActions,
        }
      : null,
    composer: bot
      ? {
          ...chatProps,
          bot,
          projectIds,
          selection,
          scope,
          chat,
          delivery,
          retry,
          follow,
          focusOnOpen,
          mounted,
          error,
          onSettings,
        }
      : null,
  };
}
export type BotPaneState = ReturnType<typeof useBotPane>;
