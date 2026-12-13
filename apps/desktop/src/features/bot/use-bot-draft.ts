import type { Bot } from "@kipivo/protocol/domain";
import { useEffect, useState } from "react";
import { chatTarget, type ChatModel } from "../../lib/bot-chat-model";
import { saveChatDraft } from "../../lib/bot-drafts";
import { selectedFolders } from "../../lib/bot-scope";

export function useBotDraft(
  userKey: string,
  bot: Bot | undefined,
  thread: string | undefined,
  models: ChatModel[],
) {
  const draftKey = `${userKey}.${bot?.id}.${thread ?? ""}`;
  const [draft, setDraft] = useState("");
  const [projectIds, setProjectIds] = useState<string[]>();
  const [choice, choose] = useState({ selection: "", pinned: "" });
  const primary = bot?.modelProfile ?? "";
  const revision = models.find((model) => model.name === primary)?.modelRevision ?? "";
  // Pin the default only for the lifetime of this draft. An explicit choice,
  // including smart routing, belongs to the conversation.
  const pinned = draft && !choice.selection ? choice.pinned || revision : "";
  const model = choice.selection || pinned;
  const chat = chatTarget(models, primary, model);
  const selection = pinned && pinned === revision ? "" : model;
  function setSelection(selection: string) {
    choose({ selection, pinned: "" });
  }
  useEffect(() => {
    if (pinned !== choice.pinned) choose({ selection: choice.selection, pinned });
  }, [pinned, choice]);
  useEffect(() => {
    if (!bot || bot.disabled) return;
    try {
      saveChatDraft(localStorage, draftKey, thread, draft, model);
    } catch {
      // Drafts are best-effort when WebView storage is disabled.
    }
  }, [bot?.id, bot?.disabled, draftKey, thread, draft, model]);

  const hasDraft = !!draft;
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
      projectIds ?? (bot && (thread || draft) ? selectedFolders(bot).map((f) => f.id) : undefined);
    if (ids) setProjectIds(selectedFolders(saved, ids).map((folder) => folder.id));
  }

  return {
    draftKey,
    draft,
    setDraft,
    projectIds,
    setProjectIds,
    rebindFolders,
    selection,
    setSelection,
    chat,
  };
}
