import type { Bot } from "@kipivo/protocol/domain";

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
