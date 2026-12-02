import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { keys } from "@kipivo/client/react";
import type { RpcInput, RpcOutput } from "@kipivo/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { View } from "react-native";
import { Action, Badge, Body, LoadError, Pending, Row, Section } from "../../ui";
import { SettingsError, type BotSettingsProps } from "./controls";

type Update = RpcInput["bots"]["update"];
type Draft = Pick<Update, "runtimeMode" | "preferredRunnerId" | "defaultExecutor">;

export function RuntimeSettings({
  client,
  workspaceId,
  botId,
  bot,
}: BotSettingsProps & {
  bot: RpcOutput["bots"]["get"];
}) {
  const { t } = useLocale();
  const cache = useQueryClient();
  const [draft, setDraft] = useState<Draft>({});
  const mode = draft.runtimeMode ?? bot.runtimeMode;
  const local = mode === "runner_executor";
  const runnerId =
    draft.preferredRunnerId === undefined ? bot.preferredRunnerId : draft.preferredRunnerId;
  const executor = draft.defaultExecutor ?? bot.defaultExecutor;
  const runtime = useQuery({
    queryKey: [...keys.workspace(workspaceId), "bot-runtime-options"],
    queryFn: ({ signal }) => client.rpc.bots.runtimeOptions({ workspaceId }, { signal }),
  });
  const runnerQuery = useQuery({ ...client.queries.runners(workspaceId), enabled: local });
  const runners = runnerQuery.data?.filter(({ kind }) => kind === "local") ?? [];
  const runner = runners.find(({ id }) => id === runnerId);
  const advertised = runnerId
    ? (runner?.capabilities?.executors ?? [])
    : runners.flatMap(({ capabilities }) => capabilities?.executors ?? []);
  const executors = [...new Set(advertised)].sort();
  const executorUnavailable = executors.length > 0 && !executors.includes(executor);
  const changed =
    mode !== bot.runtimeMode ||
    (local && (runnerId !== bot.preferredRunnerId || executor !== bot.defaultExecutor));
  const needsExecutor =
    local &&
    executorUnavailable &&
    (runnerId !== bot.preferredRunnerId || executor !== bot.defaultExecutor);
  const save = useMutation({
    mutationFn: (input: Update) => client.rpc.bots.update(input),
    onSuccess: (updated) => {
      cache.setQueryData(keys.bot(workspaceId, botId), updated);
      void cache.invalidateQueries({ queryKey: keys.workspace(workspaceId) });
      setDraft({});
    },
  });
  const cloudEnabled = runtime.data?.cloudEnabled === true;
  const canSave = changed && !save.isPending && !needsExecutor && (local || cloudEnabled);
  const cloudHint = cloudEnabled
    ? m.botRuntimeCloudHint
    : runtime.isPending
      ? m.mobileLoading
      : runtime.isError
        ? m.botRuntimeCloudCheckFailed
        : m.botRuntimeCloudUnavailable;

  function saveSettings() {
    if (!canSave) return;
    save.mutate({
      botId,
      runtimeMode: mode,
      ...(local && runnerId !== bot.preferredRunnerId && { preferredRunnerId: runnerId }),
      ...(local && executor !== bot.defaultExecutor && { defaultExecutor: executor }),
    });
  }

  const selectedBadge = <Badge label={t(m.botRuntimeSelected)} tone="accent" />;
  return (
    <Section>
      <Body tone="muted">{t(m.botSettingsRuntimeHint)}</Body>
      <Section>
        <Row
          title={t(m.botRuntimeLocal)}
          detail={t(m.botRuntimeLocalHint)}
          selected={local}
          badge={local ? selectedBadge : undefined}
          disabled={save.isPending}
          onPress={() => setDraft((current) => ({ ...current, runtimeMode: "runner_executor" }))}
        />
        <Row
          title={t(m.botRuntimeCloud)}
          detail={t(cloudHint)}
          selected={!local}
          badge={!local ? selectedBadge : undefined}
          disabled={save.isPending || !cloudEnabled}
          onPress={() => setDraft((current) => ({ ...current, runtimeMode: "cloud_pi" }))}
        />
        {runtime.isError && (
          <Action
            kind="secondary"
            label={t(m.commonTryAgain)}
            onPress={() => void runtime.refetch()}
          />
        )}
      </Section>
      {local && (
        <>
          <Section>
            <Body>{t(m.botRuntimePreferredRunner)}</Body>
            <Body tone="muted">{t(m.botRuntimePreferredRunnerHint)}</Body>
            {runnerQuery.isPending && <Pending />}
            {runnerQuery.isError && <LoadError retry={runnerQuery.refetch} />}
            {runnerId && !runner && !runnerQuery.isPending && (
              <Row title={t(m.botRuntimeRunnerUnavailable)} badge={selectedBadge} />
            )}
            {runnerQuery.data && (
              <>
                <Row
                  title={t(m.botRuntimeAutomaticRunner)}
                  selected={runnerId === null}
                  badge={runnerId === null ? selectedBadge : undefined}
                  disabled={save.isPending}
                  onPress={() => setDraft((current) => ({ ...current, preferredRunnerId: null }))}
                />
                {runners.map((item) => (
                  <Row
                    key={item.id}
                    title={item.name}
                    detail={t(item.online ? m.mobileOnline : m.mobileOffline)}
                    selected={runnerId === item.id}
                    badge={runnerId === item.id ? selectedBadge : undefined}
                    disabled={save.isPending}
                    onPress={() =>
                      setDraft((current) => ({ ...current, preferredRunnerId: item.id }))
                    }
                  />
                ))}
              </>
            )}
          </Section>
          <Section>
            <Body>{t(m.commandExecutor)}</Body>
            {executorUnavailable && <Body tone="muted">{t(m.commandSelectExecutor)}</Body>}
            {executors.map((item) => (
              <Row
                key={item}
                title={item}
                selected={executor === item}
                badge={executor === item ? selectedBadge : undefined}
                disabled={save.isPending}
                onPress={() => setDraft((current) => ({ ...current, defaultExecutor: item }))}
              />
            ))}
            {!executors.length && runnerQuery.isSuccess && (
              <Body tone="muted">{t(m.botRuntimeNoExecutors)}</Body>
            )}
          </Section>
          {bot.sandboxComputerId && <Body tone="muted">{t(m.botRuntimeSandboxAssigned)}</Body>}
        </>
      )}
      <SettingsError error={save.error} />
      <Action
        label={t(save.isPending ? m.botSettingsSaving : m.botSettingsSave)}
        disabled={!canSave}
        onPress={saveSettings}
      />
      {save.isSuccess && !changed && (
        <View accessibilityLiveRegion="polite">
          <Body tone="muted">{t(m.botRuntimeSaved)}</Body>
        </View>
      )}
    </Section>
  );
}
