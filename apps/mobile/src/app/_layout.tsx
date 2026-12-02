import * as m from "@kipivo/i18n/messages";
import { MobileDiagnostics } from "../diagnostics";
import { LocaleProvider, localeForLanguageTag, useLocale } from "@kipivo/i18n";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { getLocales } from "expo-localization";
import { Stack, type ErrorBoundaryProps } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { Platform, StatusBar } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { apiUrl, getMobileSession, type MobileAccount } from "../auth";
import { MobileAuthContext } from "../auth-session";
import { OnboardingProvider } from "../onboarding";
import { PreferencesProvider } from "../preferences";
import { Session } from "../session";
import { useTheme } from "../theme";
import { Action, Body, Pending, Screen } from "../ui";

export function ErrorBoundary({ error, retry }: ErrorBoundaryProps) {
  return (
    <SafeAreaProvider>
      <LocaleProvider initialLocale={localeForLanguageTag(getLocales()[0]?.languageTag)}>
        <PreferencesProvider>
          <ErrorFallback error={error} retry={retry} />
        </PreferencesProvider>
      </LocaleProvider>
    </SafeAreaProvider>
  );
}

function ErrorFallback({ error, retry }: ErrorBoundaryProps) {
  const { t } = useLocale();
  return (
    <Screen includeTopInset>
      <Body tone="danger">{error.message || t(m.mobileLoginError)}</Body>
      <Action label={t(m.mobileRetry)} onPress={() => void retry()} />
    </Screen>
  );
}

export default function Layout() {
  const initialLocale = localeForLanguageTag(getLocales()[0]?.languageTag);
  return (
    <SafeAreaProvider>
      <LocaleProvider initialLocale={initialLocale}>
        <PreferencesProvider>{apiUrl ? <AuthLayout /> : <Configuration />}</PreferencesProvider>
      </LocaleProvider>
    </SafeAreaProvider>
  );
}

function Configuration() {
  const { t } = useLocale();
  return (
    <Screen>
      <Body tone="danger">{t(m.mobileConfigError)}</Body>
    </Screen>
  );
}

function AuthLayout() {
  const [session, setSession] = useState<"loading" | "error" | MobileAccount | null>("loading");
  const [cleanupFailed, setCleanupFailed] = useState(false);
  const { t } = useLocale();
  const reload = useCallback(async () => {
    setSession("loading");
    try {
      const current = await getMobileSession();
      setSession(current?.user ?? null);
    } catch {
      setSession("error");
    }
  }, []);
  useEffect(() => void reload(), [reload]);

  if (session === "loading")
    return (
      <Screen>
        <Pending />
      </Screen>
    );
  if (session === "error")
    return (
      <Screen>
        <Body tone="danger">{t(m.mobileLoginError)}</Body>
        <Action label={t(m.mobileRetry)} onPress={() => void reload()} />
      </Screen>
    );
  return (
    <MobileAuthContext.Provider
      value={{
        reload,
        cleanupFailed,
        signedOut(failed) {
          setCleanupFailed(failed);
          setSession(null);
        },
      }}
    >
      {session ? <SignedIn key={session.id} account={session} /> : <Routes signedIn={false} />}
    </MobileAuthContext.Provider>
  );
}

function SignedIn({ account }: { account: MobileAccount }) {
  const [cache] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: 1 } } }));
  return (
    <QueryClientProvider client={cache}>
      <Session account={account}>
        <OnboardingProvider>
          <MobileDiagnostics />
          <Routes signedIn />
        </OnboardingProvider>
      </Session>
    </QueryClientProvider>
  );
}

function Routes({ signedIn }: { signedIn: boolean }) {
  const { t } = useLocale();
  const theme = useTheme();
  return (
    <>
      <StatusBar barStyle={theme.dark ? "light-content" : "dark-content"} />
      <Stack
        screenOptions={{
          contentStyle: { backgroundColor: theme.canvas },
          headerStyle: { backgroundColor: theme.panel },
          headerTintColor: theme.accent,
          headerBackButtonDisplayMode: "minimal",
        }}
      >
        <Stack.Protected guard={signedIn}>
          <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
          <Stack.Screen name="index" options={{ headerShown: false }} />
          <Stack.Screen
            name="bots/index"
            options={{
              title: t(m.botTitle),
              headerLargeTitleEnabled: Platform.OS === "ios",
            }}
          />
          <Stack.Screen name="bots/[botId]" options={{ title: t(m.botTitle) }} />
          <Stack.Screen
            name="bots/[botId]/settings/index"
            options={{ title: t(m.botSettingsTitle) }}
          />
          <Stack.Screen
            name="bots/[botId]/settings/[section]"
            options={{ title: t(m.botSettingsTitle) }}
          />
          <Stack.Screen name="projects/[projectId]" options={{ title: t(m.mobileTasks) }} />
          <Stack.Screen name="tasks/[taskId]" options={{ title: t(m.mobileRuns) }} />
          <Stack.Screen name="runs/[runId]" options={{ title: t(m.mobileRun) }} />
          <Stack.Screen
            name="approvals/[approvalId]"
            options={{ title: t(m.activityPendingApprovals) }}
          />
          <Stack.Screen name="skills" options={{ title: t(m.botSettingsSkills) }} />
          <Stack.Screen name="files" options={{ title: t(m.fileLibraryTitle) }} />
          <Stack.Screen name="connectors" options={{ title: t(m.mobileConnectors) }} />
          <Stack.Screen name="settings/quiet-hours" options={{ title: t(m.inboxQuiet) }} />
          <Stack.Screen name="settings/account" options={{ title: t(m.mobileAccountSecurity) }} />
          <Stack.Screen name="settings/approvals" options={{ title: t(m.mobilePermissions) }} />
          <Stack.Screen name="settings/runners" options={{ title: t(m.mobileManageDevices) }} />
          <Stack.Screen name="settings/memory" options={{ title: t(m.mobileMemoryLibrary) }} />
          <Stack.Screen name="settings/usage" options={{ title: t(m.settingsUsage) }} />
          <Stack.Screen
            name="dispatch"
            options={{ title: t(m.mobileDispatch), presentation: "modal" }}
          />
        </Stack.Protected>
        <Stack.Protected guard={!signedIn}>
          <Stack.Screen name="sign-in" options={{ title: "Kipivo" }} />
        </Stack.Protected>
      </Stack>
    </>
  );
}
