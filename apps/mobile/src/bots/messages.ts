import { keys } from "@kipivo/client/react";
import type { KipivoClient } from "@kipivo/client/react";
import type { RpcOutput } from "@kipivo/protocol";
import { infiniteQueryOptions, type InfiniteData } from "@tanstack/react-query";

export type BotMessage = RpcOutput["messages"]["list"][number];
type Cursor = string | undefined;
type MessagePage = BotMessage[];

export function conversationOptions(client: KipivoClient, workspaceId: string, botId: string) {
  return infiniteQueryOptions({
    queryKey: [...keys.botMessages(workspaceId, botId), "mobile-history"],
    initialPageParam: undefined as Cursor,
    queryFn: ({ pageParam: before, signal }) =>
      client.rpc.messages.list({ botId, before }, { signal }),
    getNextPageParam: (page) => page[0]?.id,
  });
}

export function newestMessages(pages: MessagePage[], focusedApprovalId?: string) {
  return pages.flatMap((page) =>
    page
      .filter((message) => !focusedApprovalId || message.approvalId !== focusedApprovalId)
      .reverse(),
  );
}

export function cacheSentMessage(
  current: InfiniteData<MessagePage> | undefined,
  message: BotMessage,
): InfiniteData<MessagePage> | undefined {
  if (!current) return current;
  if (current.pages.some((page) => page.some(({ id }) => id === message.id))) return current;
  const [latest = [], ...older] = current.pages;
  return {
    ...current,
    pages: [[...latest, message].sort((left, right) => left.id.localeCompare(right.id)), ...older],
  };
}
