import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useIsFocused } from "expo-router";
import { useEffect, useState } from "react";
import { AppState, View } from "react-native";
import { Action, Body, Heading, Section } from "../../ui";
import {
  SelectableSetting,
  SettingsActions,
  SettingsDate,
  SettingsError,
  SettingsItem,
  SettingsList,
  useConfirmRemove,
  useSettingsMutation,
  type BotSettingsProps,
} from "./controls";
import { linkCommand, linkStatus, type PendingTelegramLink } from "./telegram-link";

export function TelegramSettings({ client, workspaceId, botId }: BotSettingsProps) {
  const { t } = useLocale();
  const confirmRemove = useConfirmRemove();
  const isFocused = useIsFocused();
  const [pending, setPending] = useState<PendingTelegramLink>();
  const [linked, setLinked] = useState(false);
  const [appState, setAppState] = useState(AppState.currentState);
  const query = useQuery({
    ...client.queries.channels(workspaceId, botId),
    refetchInterval:
      isFocused && appState === "active" && pending
        ? (current) =>
            linkStatus(pending, current.state.data ?? [], Date.now()) === "waiting" ? 3_000 : false
        : false,
  });
  const status = pending ? linkStatus(pending, query.data ?? [], Date.now()) : undefined;
  const bind = useMutation({
    mutationFn: () => client.rpc.channels.createLink({ botId }),
    gcTime: 0,
  });
  const unbind = useSettingsMutation(workspaceId, (bindingId: string) =>
    client.rpc.channels.unbind({ bindingId }),
  );
  const [, setClock] = useState(0);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", setAppState);
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    if (!pending) return;
    const syncClock = () => setClock(Date.now());
    const timer = setTimeout(syncClock, Math.max(0, Date.parse(pending.expiresAt) - Date.now()));
    return () => clearTimeout(timer);
  }, [pending]);

  useEffect(() => {
    if (status !== "linked") return;
    setPending(undefined);
    setLinked(true);
  }, [status]);

  function startLink() {
    if (!query.data) return;
    const previousIds = query.data.map((binding) => binding.id);
    setLinked(false);
    bind.mutate(undefined, {
      onSuccess: (link) => {
        setPending({ ...link, previousIds });
        bind.reset();
      },
    });
  }

  return (
    <>
      <Section>
        <Body tone="muted">{t(m.botSettingsTelegramHint)}</Body>
        {status === "waiting" && pending ? (
          <SettingsItem>
            <Body>{t(m.telegramLinkHint)}</Body>
            <SelectableSetting monospace>{linkCommand(pending.code)}</SelectableSetting>
            <Body tone="muted">{t(m.telegramCopyHint)}</Body>
            <SettingsDate label={t(m.telegramExpires)} iso={pending.expiresAt} />
            <Body tone="muted">{t(m.telegramWaiting)}</Body>
            <Action
              label={t(m.botSettingsRefresh)}
              kind="secondary"
              disabled={query.isFetching}
              onPress={() => void query.refetch()}
            />
          </SettingsItem>
        ) : (
          <>
            <View accessibilityLiveRegion="polite">
              {status === "expired" && <Body>{t(m.telegramExpired)}</Body>}
              {(linked || status === "linked") && <Body>{t(m.telegramLinked)}</Body>}
            </View>
            <Action
              label={t(bind.isPending ? m.telegramGeneratingCode : m.telegramGenerateCode)}
              disabled={bind.isPending || unbind.isPending || !query.data || query.isError}
              onPress={startLink}
            />
          </>
        )}
        <SettingsError error={bind.error} />
      </Section>
      <SettingsList query={query} empty={t(m.telegramEmpty)}>
        {(bindings) =>
          bindings.map((binding) => (
            <SettingsItem key={binding.id}>
              <Heading>{binding.label || t(m.telegramChat)}</Heading>
              <Body tone="muted">{binding.chatId}</Body>
              <SettingsError error={unbind.variables === binding.id ? unbind.error : null} />
              <SettingsActions>
                <Action
                  label={t(
                    unbind.isPending && unbind.variables === binding.id
                      ? m.botSettingsRemoving
                      : m.telegramUnlink,
                  )}
                  kind="secondary"
                  disabled={unbind.isPending || bind.isPending}
                  onPress={() =>
                    confirmRemove(t(m.telegramUnlink), t(m.telegramUnlinkHint), () =>
                      unbind.mutate(binding.id),
                    )
                  }
                />
              </SettingsActions>
            </SettingsItem>
          ))
        }
      </SettingsList>
    </>
  );
}
