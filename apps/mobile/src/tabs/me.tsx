import * as m from "@kipivo/i18n/messages";
import { MobileDiagnosticsSetting } from "../diagnostics";
import { keys, useRunners } from "@kipivo/client/react";
import { useLocale } from "@kipivo/i18n";
import { mobileRuleCount, settingsToday, consoleOnline } from "@kipivo/i18n/messages";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Constants from "expo-constants";
import { useRouter } from "expo-router";
import { useState } from "react";
import { Linking, StyleSheet, Switch, Text, View } from "react-native";
import { apiUrl, signOutSession } from "../auth";
import { useMobileAuth } from "../auth-session";
import { disablePush, enablePush, hasRegisteredPush, unregisterPush } from "../notifications";
import { useReplayOnboarding } from "../onboarding";
import { usePreferences } from "../preferences";
import { useSession } from "../session";
import { useAccountUsage } from "../settings-usage";
import { useTheme } from "../theme";
import { Body, GroupedCard, GroupedRow } from "../ui";
import { TabPage } from "./page";

const appearanceLabels = {
  system: m.appearanceSystem,
  dark: m.appearanceDark,
  light: m.appearanceLight,
};

export function MeScreen() {
  const { client, workspaceId, account, workspaces, selectWorkspace } = useSession();
  const { signedOut } = useMobileAuth();
  const { preferences, saveFailed, loaded, update } = usePreferences();
  const replay = useReplayOnboarding();
  const router = useRouter();
  const { locale, t } = useLocale();
  const theme = useTheme();
  const usage = useAccountUsage();
  const runners = useRunners(client, workspaceId);
  const rules = useQuery(client.queries.approvalRules(workspaceId));
  const [expanded, setExpanded] = useState<"workspace" | "theme" | "language">();
  const [linkFailed, setLinkFailed] = useState(false);
  const cache = useQueryClient();
  const pushKey = [...keys.workspace(workspaceId), "local-push"] as const;
  const registered = useQuery({
    queryKey: pushKey,
    queryFn: hasRegisteredPush,
    staleTime: Infinity,
  });
  const notifications = useMutation({
    mutationFn: async (on: boolean) => {
      if (on) return enablePush(client.rpc, locale);
      await disablePush(client.rpc);
      return "off" as const;
    },
    onSuccess: (result) => cache.setQueryData(pushKey, result === "enabled"),
  });
  const logout = useMutation({
    mutationFn: async () => {
      const pushRemoved = await unregisterPush(client.rpc).then(
        () => true,
        () => false,
      );
      const revoked = await signOutSession();
      signedOut(!pushRemoved || !revoked);
    },
  });
  const languageLabels = { system: t(m.appearanceSystem), en: "English", zh: "中文" };
  const displayName = account.name || account.email || t(m.consoleAccount);
  const spent = usage.data
    ? t(settingsToday, {
        amount: new Intl.NumberFormat(locale, { currency: "USD", style: "currency" }).format(
          usage.data.todayCents / 100,
        ),
      })
    : undefined;
  const online = runners.data?.filter(({ online }) => online).length;
  function openPublicPage(path: string) {
    if (!apiUrl) return;
    setLinkFailed(false);
    void Linking.openURL(new URL(`/${locale}/${path}`, apiUrl).href).catch(() =>
      setLinkFailed(true),
    );
  }
  return (
    <TabPage title={t(m.mobileMe)} scroll>
      <GroupedCard>
        <View style={styles.profile}>
          <View style={[styles.avatar, { backgroundColor: theme.sunken }]}>
            <Text style={{ color: theme.accent, fontSize: 24, fontWeight: "700" }}>
              {Array.from(displayName)[0]?.toLocaleUpperCase(locale)}
            </Text>
          </View>
          <View style={styles.identity}>
            <Text style={{ color: theme.ink, fontSize: 18, fontWeight: "700" }}>{displayName}</Text>
            {account.email && account.email !== displayName && (
              <Body tone="muted">{account.email}</Body>
            )}
          </View>
        </View>
        <GroupedRow
          title={t(m.settingsUsage)}
          detail={spent}
          icon="insights"
          onPress={() => router.push("/settings/usage")}
        />
      </GroupedCard>

      {workspaces.length > 1 && (
        <GroupedCard title={t(m.consoleWorkspace)}>
          <GroupedRow
            title={workspaces.find(({ id }) => id === workspaceId)?.name ?? t(m.consoleWorkspace)}
            icon="workspaces"
            onPress={() => setExpanded(expanded === "workspace" ? undefined : "workspace")}
          />
          {expanded === "workspace" &&
            workspaces
              .filter(({ id }) => id !== workspaceId)
              .map(({ id, name }) => (
                <GroupedRow
                  key={id}
                  title={name}
                  onPress={() => {
                    selectWorkspace(id);
                    setExpanded(undefined);
                  }}
                />
              ))}
        </GroupedCard>
      )}

      <GroupedCard>
        <MobileDiagnosticsSetting />
      </GroupedCard>

      <GroupedCard title={t(m.mobileBotDevices)}>
        <GroupedRow
          title={t(m.mobilePermissions)}
          detail={rules.data && t(mobileRuleCount, { count: rules.data.length })}
          icon="admin-panel-settings"
          onPress={() => router.push("/settings/approvals")}
        />
        <GroupedRow
          title={t(m.mobileManageDevices)}
          detail={online === undefined ? undefined : t(consoleOnline, { count: online })}
          icon="devices"
          onPress={() => router.push("/settings/runners")}
        />
        <GroupedRow
          title={t(m.mobileMemoryLibrary)}
          icon="bookmarks"
          onPress={() => router.push("/settings/memory")}
        />
      </GroupedCard>

      <GroupedCard title={t(m.mobilePreferences)}>
        <GroupedRow
          title={t(m.inboxQuiet)}
          icon="notifications-none"
          onPress={() => router.push("/settings/quiet-hours")}
        />
        <GroupedRow
          title={t(m.mobilePushNotifications)}
          icon="notifications-none"
          accessory={
            <Switch
              accessibilityLabel={t(m.mobilePushNotifications)}
              disabled={notifications.isPending || registered.isPending || logout.isPending}
              hitSlop={8}
              value={registered.data ?? false}
              onValueChange={notifications.mutate}
            />
          }
        />
        {notifications.isError && (
          <View style={styles.error}>
            <Body tone="danger">
              {t(notifications.variables ? m.mobileNotifyError : m.mobilePushDisableError)}
            </Body>
          </View>
        )}
        {(notifications.data === "denied" || notifications.data === "unavailable") && (
          <View style={styles.error}>
            <Body tone="muted">
              {t(
                notifications.data === "denied"
                  ? m.mobileNotifyDisabled
                  : m.mobileNotifyUnavailable,
              )}
            </Body>
          </View>
        )}
        <GroupedRow
          title={t(m.appearance)}
          value={t(appearanceLabels[preferences.theme])}
          icon="contrast"
          onPress={() => setExpanded(expanded === "theme" ? undefined : "theme")}
        />
        {expanded === "theme" &&
          loaded &&
          (["system", "dark", "light"] as const).map((mode) => (
            <GroupedRow
              key={mode}
              title={t(appearanceLabels[mode])}
              selected={preferences.theme === mode}
              onPress={() => {
                update({ theme: mode });
                setExpanded(undefined);
              }}
            />
          ))}
        <GroupedRow
          title={t(m.language)}
          value={languageLabels[preferences.language]}
          icon="language"
          onPress={() => setExpanded(expanded === "language" ? undefined : "language")}
        />
        {expanded === "language" &&
          loaded &&
          (["system", "zh", "en"] as const).map((language) => (
            <GroupedRow
              key={language}
              title={languageLabels[language]}
              selected={preferences.language === language}
              onPress={() => {
                update({ language });
                setExpanded(undefined);
              }}
            />
          ))}
        <GroupedRow
          title={t(m.mobileHaptics)}
          icon="vibration"
          accessory={
            <Switch
              accessibilityLabel={t(m.mobileHaptics)}
              disabled={!loaded}
              hitSlop={8}
              value={preferences.haptics}
              onValueChange={(haptics) => update({ haptics })}
            />
          }
        />
        {saveFailed && (
          <View style={styles.error}>
            <Body tone="danger">{t(m.mobilePreferenceSaveFailed)}</Body>
          </View>
        )}
      </GroupedCard>

      <GroupedCard>
        <GroupedRow
          title={t(m.mobileAccountSecurity)}
          icon="lock-outline"
          onPress={() => router.push("/settings/account")}
        />
      </GroupedCard>

      <GroupedCard title={t(m.mobileAbout)}>
        <GroupedRow title={t(m.mobileOnboardingReplay)} icon="help-outline" onPress={replay} />
        <GroupedRow
          title={t(m.publicDocsTitle)}
          icon="open-in-new"
          onPress={() => openPublicPage("docs")}
        />
        <GroupedRow
          title={t(m.publicPrivacyTitle)}
          icon="open-in-new"
          onPress={() => openPublicPage("privacy")}
        />
        <GroupedRow
          title={t(m.publicTermsTitle)}
          icon="open-in-new"
          onPress={() => openPublicPage("terms")}
        />
        {linkFailed && (
          <View style={styles.error}>
            <Body tone="danger">{t(m.mobileLoadError)}</Body>
          </View>
        )}
        <GroupedRow
          title={t(m.mobileVersion)}
          value={Constants.expoConfig?.version ?? "—"}
          icon="info-outline"
        />
        <GroupedRow
          title={t(m.mobileLogout)}
          icon="logout"
          onPress={logout.isPending || notifications.isPending ? undefined : () => logout.mutate()}
        />
        {logout.isError && (
          <View style={styles.error}>
            <Body tone="danger">{t(m.mobileLogoutError)}</Body>
          </View>
        )}
      </GroupedCard>
    </TabPage>
  );
}
const styles = StyleSheet.create({
  profile: { flexDirection: "row", alignItems: "center", gap: 14, padding: 14 },
  avatar: {
    width: 52,
    height: 52,
    borderRadius: 26,
    alignItems: "center",
    justifyContent: "center",
  },
  identity: { flex: 1 },
  error: { padding: 12 },
});
