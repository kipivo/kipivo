import { useStore } from "zustand";
import type { Bot } from "@kipivo/protocol/domain";
import type { BotPaneStore, BotPaneData } from "../../stores/bot-pane-store";
import { useEffect } from "react";
import { chatTarget, type ChatModel } from "../../lib/bot-chat-model";
import { saveChatDraft } from "../../lib/bot-drafts";
import { selectedFolders } from "../../lib/bot-scope";

export function useBotDraft({
  userKey,
  bot,
  thread,
  models,
  hasDraft,
  choice,
  projectIds,
  pane,
}: Pick<BotPaneData, "bot" | "thread" | "choice" | "projectIds"> & {
  hasDraft: boolean;
  userKey: string;
  models: ChatModel[];
  pane: BotPaneStore;
}) {
  const draftKey = `${userKey}.${bot?.id}.${thread ?? ""}`;
  const primary = bot?.modelProfile ?? "";
  const revision = models.find((model) => model.name === primary)?.modelRevision ?? "";
  // Pin the default only for the lifetime of this draft. An explicit choice,
  // including smart routing, belongs to the conversation.
  const pinned = hasDraft && !choice.selection ? choice.pinned || revision : "";
  const model = choice.selection || pinned;
  const chat = chatTarget(models, primary, model);
  const selection = pinned && pinned === revision ? "" : model;
  useEffect(() => {
    if (pinned !== choice.pinned) pane.pinRevision(choice, pinned);
  }, [pinned, choice, pane]);
  useEffect(() => {
    if (!bot) return;
    try {
      localStorage.setItem(userKey, bot.id);
      if (bot.disabled) return;
      localStorage.setItem(`${userKey}.${bot.id}`, thread ?? "");
      const key = draftKey + ".folders";
      // Persist a snapshot even when the user selected all current folders.
      if (projectIds || thread || hasDraft)
        localStorage.setItem(
          key,
          JSON.stringify(projectIds ?? selectedFolders(bot).map((f) => f.id)),
        );
      else localStorage.removeItem(key);
    } catch {
      // Restoring the selection is optional when local storage is unavailable.
    }
  }, [userKey, bot, thread, draftKey, projectIds, hasDraft]);

  function rebindFolders(saved: Bot) {
    // Binding a project mid-draft must not implicitly include it in the request.
    const ids =
      projectIds ??
      (bot && (thread || hasDraft) ? selectedFolders(bot).map((f) => f.id) : undefined);
    if (ids) pane.setProjectIds(selectedFolders(saved, ids).map((folder) => folder.id));
  }

  return {
    persistence: { pane, bot, thread, draftKey, model },
    draftKey,
    rebindFolders,
    selection,
    chat,
  };
}

// Subscribe separately so editing a draft does not render the conversation.
export function BotDraftPersistence({
  pane,
  bot,
  thread,
  draftKey,
  model,
}: ReturnType<typeof useBotDraft>["persistence"]) {
  const draft = useStore(pane.store, (s) => s.draft);
  useEffect(() => {
    if (!bot || bot.disabled) return;
    try {
      saveChatDraft(localStorage, draftKey, thread, draft, model);
    } catch {
      // Drafts are best-effort when WebView storage is disabled.
    }
  }, [bot?.id, bot?.disabled, draftKey, thread, draft, model]);

  return null;
}
