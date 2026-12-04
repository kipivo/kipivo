import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { Checkbox } from "@kipivo/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useConsole } from "@kipivo/blocks";
import { useAction } from "@kipivo/diff/shared";
import {
  SettingsError,
  SettingsListStatus,
  SettingsSection,
  type Bot,
} from "@kipivo/blocks/chat-support";

export function BotIntegrationSettings({ bot }: { bot: Bot }) {
  const { client } = useConsole();
  const { t } = useLocale();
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
    <SettingsSection title={t(m.mcpTitle)} description={t(m.mcpBotDescription)}>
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
            className="flex cursor-pointer items-center gap-3 rounded-control border border-border p-3"
          >
            <Checkbox
              checked={capabilities.data.includes(server.id)}
              disabled={action.pending}
              onCheckedChange={(enabled) => {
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
        <p className="text-sm text-muted-foreground">{t(m.mcpEmpty)}</p>
      )}
    </SettingsSection>
  );
}
