import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { keys } from "@kipivo/client/react";
import type { RpcOutput } from "@kipivo/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Action, Badge, Body, LoadError, Pending, Row, Section } from "../../ui";
import { SettingsError, type BotSettingsProps } from "./controls";

const scopes = ["local", "team", "private"] as const;
type Scope = (typeof scopes)[number];
const scopeCopy = {
  local: { label: m.computerLocal, hint: m.computerLocalHint },
  team: { label: m.computerTeam, hint: m.computerTeamHint },
  private: { label: m.computerPrivate, hint: m.computerPrivateHint },
} satisfies Record<Scope, { label: typeof m.computerLocal; hint: typeof m.computerLocalHint }>;
const stateLabels = {
  suspended: m.computerStateSuspended,
  starting: m.computerStateStarting,
  running: m.computerStateRunning,
  failed: m.computerStateFailed,
};

export function ComputerSettings({
  client,
  workspaceId,
  botId,
  bot,
}: BotSettingsProps & {
  bot: RpcOutput["bots"]["get"];
}) {
  const { t } = useLocale();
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
      <Body tone="muted">{t(m.botSettingsComputerHint)}</Body>
      {bot.sandboxComputerId && !computer && <Body tone="muted">{t(m.computerUnavailable)}</Body>}
      {computer && (
        <Body>
          {t(m.computerCurrent)}: {computer.name} · {t(stateLabels[computer.state])}
        </Body>
      )}
      {scopes.map((scope) => (
        <Row
          key={scope}
          title={t(scopeCopy[scope].label)}
          detail={t(scopeCopy[scope].hint)}
          selected={scope === selected}
          disabled={save.isPending}
          badge={
            scope === current ? <Badge label={t(m.computerSelected)} tone="accent" /> : undefined
          }
          onPress={() => setDraft(scope)}
        />
      ))}
      <SettingsError error={save.error} />
      <Action
        label={t(save.isPending ? m.botSettingsSaving : m.botSettingsSave)}
        disabled={!selected || selected === current || save.isPending}
        onPress={() => {
          if (selected) save.mutate(selected);
        }}
      />
    </Section>
  );
}
