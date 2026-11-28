import { keys } from "@kipivo/client/react";
import type { RpcOutput } from "@kipivo/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Action, Badge, Body, LoadError, Pending, Row, Section, useCopy } from "../../ui";
import { SettingsError, type BotSettingsProps } from "./controls";

const scopes = ["local", "team", "private"] as const;
type Scope = (typeof scopes)[number];

export function ComputerSettings({
  client,
  workspaceId,
  botId,
  bot,
}: BotSettingsProps & {
  bot: RpcOutput["bots"]["get"];
}) {
  const t = useCopy();
  const cache = useQueryClient();
  const [draft, setDraft] = useState<Scope>();
  const computers = useQuery({
    queryKey: [...keys.workspace(workspaceId), "sandbox-computers"],
    queryFn: ({ signal }) => client.rpc.sandbox.list({ workspaceId }, { signal }),
  });
  const computer = computers.data?.find(({ id }) => id === bot.sandboxComputerId);
  const current = bot.sandboxComputerId ? computer?.scope : "local";
  const selected = draft ?? current;
  const save = useMutation({
    mutationFn: (scope: Scope) => client.rpc.sandbox.configure({ botId, scope }),
    onSuccess: async (updated) => {
      cache.setQueryData(client.queries.bot(workspaceId, botId).queryKey, {
        ...bot,
        sandboxComputerId: updated?.id ?? null,
      });
      await cache.invalidateQueries({ queryKey: keys.workspace(workspaceId) });
      setDraft(undefined);
    },
  });
  if (computers.isPending) return <Pending />;
  if (computers.isError) return <LoadError retry={computers.refetch} />;
  return (
    <Section>
      <Body tone="muted">{t("botSettings.computerHint")}</Body>
      {bot.sandboxComputerId && !computer && <Body tone="muted">{t("computer.unavailable")}</Body>}
      {computer && (
        <Body>
          {t("computer.current")}: {computer.name} · {t(`computer.state.${computer.state}`)}
        </Body>
      )}
      {scopes.map((scope) => (
        <Row
          key={scope}
          title={t(`computer.${scope}`)}
          detail={t(`computer.${scope}Hint`)}
          selected={scope === selected}
          disabled={save.isPending}
          badge={
            scope === current ? <Badge label={t("computer.selected")} tone="accent" /> : undefined
          }
          onPress={() => setDraft(scope)}
        />
      ))}
      <SettingsError error={save.error} />
      <Action
        label={t(save.isPending ? "botSettings.saving" : "botSettings.save")}
        disabled={!selected || selected === current || save.isPending}
        onPress={() => {
          if (selected) save.mutate(selected);
        }}
      />
    </Section>
  );
}
