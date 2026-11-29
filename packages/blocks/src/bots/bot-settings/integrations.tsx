import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useWorkbench } from "../../workbench/context";
import { useAction, useMessages } from "../../shared";
import { SettingsError, SettingsListStatus, SettingsSection, type Bot } from "./shared";

export function BotIntegrationSettings({ bot }: { bot: Bot }) {
  const { client } = useWorkbench();
  const { t } = useMessages();
  const cache = useQueryClient();
  const action = useAction();
  const servers = useQuery({
    queryKey: ["mcp", bot.workspaceId, "visible"],
    queryFn: () => client.rpc.mcp.list({ workspaceId: bot.workspaceId }),
  });
  const queryKey = ["mcp", bot.workspaceId, bot.id, "capabilities"];
  const capabilities = useQuery({
    queryKey,
    queryFn: () => client.rpc.mcp.capabilities({ botId: bot.id }),
  });
  return (
    <SettingsSection title="mcp.title" description="mcp.botDescription">
      <SettingsListStatus
        pending={servers.isPending || capabilities.isPending}
        error={servers.error ?? capabilities.error}
        retry={() => {
          void servers.refetch();
          void capabilities.refetch();
        }}
      />
      <SettingsError error={action.error} />
      {capabilities.data &&
        servers.data?.map((server) => (
          <label
            key={server.id}
            className="flex items-center gap-3 rounded-control border border-line p-3"
          >
            <input
              type="checkbox"
              className="size-4 accent-primary"
              checked={capabilities.data.includes(server.id)}
              disabled={action.pending}
              onChange={(event) => {
                const enabled = event.target.checked;
                void action.perform(async () => {
                  await client.rpc.mcp.setCapability({
                    serverId: server.id,
                    botId: bot.id,
                    enabled,
                  });
                  await cache.invalidateQueries({ queryKey });
                });
              }}
            />
            <span className="text-sm font-medium wrap-anywhere">{server.name}</span>
          </label>
        ))}
      {servers.data?.length === 0 && (
        <p className="text-sm text-muted-foreground">{t("mcp.empty")}</p>
      )}
    </SettingsSection>
  );
}
