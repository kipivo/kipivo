import { keys } from "@kipivo/client/react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { SkillSettings } from "./bots/settings/skills";
import { useSession } from "./session";
import { EmptyState, GroupedCard, GroupedRow, LoadError, Pending, Screen, useCopy } from "./ui";

export function WorkspaceSkills() {
  const { client, workspaceId } = useSession();
  return (
    <Screen adjustForKeyboard>
      <SkillSettings client={client} workspaceId={workspaceId} />
    </Screen>
  );
}

export function WorkspaceConnectors() {
  const { client, workspaceId } = useSession();
  const t = useCopy();
  const bots = useQuery(client.queries.bots(workspaceId));
  const servers = useQuery({
    queryKey: [...keys.workspace(workspaceId), "mcp"],
    queryFn: ({ signal }) => client.rpc.mcp.list({ workspaceId }, { signal }),
  });
  const channels = useQueries({
    queries: (bots.data ?? []).map((bot) => client.queries.channels(workspaceId, bot.id)),
  });
  const bindings = channels.flatMap(({ data }, index) => {
    const bot = bots.data?.[index];
    return bot && data ? data.map((binding) => ({ ...binding, botName: bot.name })) : [];
  });
  return (
    <Screen>
      <GroupedCard title={t("mcp.title")}>
        {servers.isPending ? (
          <Pending />
        ) : servers.isError ? (
          <LoadError retry={servers.refetch} />
        ) : servers.data.length ? (
          servers.data.map((server) => (
            <GroupedRow
              key={server.id}
              title={server.name}
              detail={
                server.provider === "github"
                  ? "GitHub"
                  : server.transport === "sse"
                    ? "SSE"
                    : "HTTP"
              }
              icon="dns"
            />
          ))
        ) : (
          <EmptyState title={t("mcp.empty")} />
        )}
      </GroupedCard>
      <GroupedCard title={t("mobile.connectedChannels")}>
        {bots.isPending || channels.some(({ isPending }) => isPending) ? (
          <Pending />
        ) : bots.isError || channels.some(({ isError }) => isError) ? (
          <LoadError
            retry={() =>
              void Promise.all([bots.refetch(), ...channels.map((channel) => channel.refetch())])
            }
          />
        ) : bindings.length ? (
          bindings.map((binding) => (
            <GroupedRow
              key={binding.id}
              title={binding.label || "Telegram"}
              detail={binding.botName}
              value={binding.label ? "Telegram" : undefined}
              icon="forum"
            />
          ))
        ) : (
          <EmptyState title={t("mobile.noConnectedChannels")} />
        )}
      </GroupedCard>
    </Screen>
  );
}
