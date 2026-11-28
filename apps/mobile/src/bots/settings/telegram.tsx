import { useMutation, useQuery } from "@tanstack/react-query";
import { useIsFocused } from "expo-router";
import { useEffect, useState } from "react";
import { AppState, View } from "react-native";
import { Action, Body, Heading, Section, useCopy } from "../../ui";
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
  const t = useCopy();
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
        <Body tone="muted">{t("botSettings.telegramHint")}</Body>
        {status === "waiting" && pending ? (
          <SettingsItem>
            <Body>{t("telegram.linkHint")}</Body>
            <SelectableSetting monospace>{linkCommand(pending.code)}</SelectableSetting>
            <Body tone="muted">{t("telegram.copyHint")}</Body>
            <SettingsDate label="telegram.expires" iso={pending.expiresAt} />
            <Body tone="muted">{t("telegram.waiting")}</Body>
            <Action
              label={t("botSettings.refresh")}
              kind="secondary"
              disabled={query.isFetching}
              onPress={() => void query.refetch()}
            />
          </SettingsItem>
        ) : (
          <>
            <View accessibilityLiveRegion="polite">
              {status === "expired" && <Body>{t("telegram.expired")}</Body>}
              {(linked || status === "linked") && <Body>{t("telegram.linked")}</Body>}
            </View>
            <Action
              label={t(bind.isPending ? "telegram.generatingCode" : "telegram.generateCode")}
              disabled={bind.isPending || unbind.isPending || !query.data || query.isError}
              onPress={startLink}
            />
          </>
        )}
        <SettingsError error={bind.error} />
      </Section>
      <SettingsList query={query} empty="telegram.empty">
        {(bindings) =>
          bindings.map((binding) => (
            <SettingsItem key={binding.id}>
              <Heading>{binding.label || t("telegram.chat")}</Heading>
              <Body tone="muted">{binding.chatId}</Body>
              <SettingsError error={unbind.variables === binding.id ? unbind.error : null} />
              <SettingsActions>
                <Action
                  label={t(
                    unbind.isPending && unbind.variables === binding.id
                      ? "botSettings.removing"
                      : "telegram.unlink",
                  )}
                  kind="secondary"
                  disabled={unbind.isPending || bind.isPending}
                  onPress={() =>
                    confirmRemove("telegram.unlink", "telegram.unlinkHint", () =>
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
