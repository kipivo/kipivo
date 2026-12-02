import { keys } from "@kipivo/client/react";
import type { KipivoClient } from "@kipivo/client/react";
import type { RpcOutput } from "@kipivo/protocol";
import { infiniteQueryOptions, type InfiniteData } from "@tanstack/react-query";

export type BotMessage = RpcOutput["messages"]["list"][number];
export type MobileBot = RpcOutput["bots"]["list"][number];
export type MobileActivity = RpcOutput["bots"]["activity"];
type Cursor = string | undefined;
type MessagePage = BotMessage[];

export function groupMobileBots(
  bots: readonly MobileBot[],
  projects: ReadonlyMap<string, string>,
  activity: Pick<MobileActivity, "runs" | "approvals"> | undefined,
  search: string,
  now: number,
) {
  const running = new Set(activity?.runs.map(({ botId }) => botId));
  const pending = new Set(activity?.approvals.flatMap(({ botId }) => (botId ? [botId] : [])));
  const query = search.trim().toLocaleLowerCase();
  const groups = {
    working: [] as MobileBot[],
    settled: [] as MobileBot[],
    snoozed: [] as MobileBot[],
  };
  for (const bot of bots) {
    const project = projects.get(bot.defaultProjectId ?? "");
    if (
      query &&
      ![bot.name, project, bot.defaultExecutor, bot.defaultModel].some((field) =>
        field?.toLocaleLowerCase().includes(query),
      )
    )
      continue;
    const snoozed = !!bot.snoozedUntil && Date.parse(bot.snoozedUntil) > now;
    if (running.has(bot.id) || pending.has(bot.id)) groups.working.push(bot);
    else if (snoozed) groups.snoozed.push(bot);
    else groups.settled.push(bot);
  }
  return { groups, running, pending };
}

export function defaultRunTab(
  status: RpcOutput["runs"]["get"]["status"],
  focusDiff: boolean,
): "review" | "timeline" {
  if (focusDiff) return "review";
  if (status === "queued" || status === "dispatching" || status === "running") return "timeline";
  return "review";
}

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
