import type { Bot, BotHistoryEntry } from "@kipivo/protocol/domain";

export function selectedFolders(bot: Bot, projectIds?: readonly string[]) {
  // A detached folder must never silently broaden a search to the remaining folders.
  return bot.folders.filter(
    (item) =>
      item.workspaceId === bot.workspaceId &&
      (projectIds === undefined || projectIds.includes(item.id)),
  );
}

export function taskFolder(bot: Bot, projectId: string) {
  return selectedFolders(bot, [projectId]).find((item) => item.access === "write");
}

export function restoreFolderSelection(bot: Bot, encoded: string) {
  try {
    const ids: unknown = JSON.parse(encoded);
    if (Array.isArray(ids) && ids.every((id) => typeof id === "string")) {
      return selectedFolders(bot, ids).map((folder) => folder.id);
    }
  } catch {
    // Corrupt preferences must not expand a user's explicit selection.
  }
  return [];
}

// A missing preference is not permission to add every folder to an existing
// conversation. Only resume an explicit user turn in this exact thread.
export function resumeFolderSelection(
  bot: Bot,
  encoded: string | null,
  threadId: string | undefined,
  last: Pick<BotHistoryEntry, "threadId" | "projectIds" | "initiatedBy"> | undefined,
  hasDraft: boolean,
) {
  if (encoded !== null) return restoreFolderSelection(bot, encoded);
  if (hasDraft) return [];
  if (!threadId) return undefined;
  if (last?.threadId !== threadId || last.initiatedBy || !last.projectIds) return [];
  return selectedFolders(bot, last.projectIds).map((folder) => folder.id);
}
