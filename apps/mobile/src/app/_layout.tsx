import { LocaleProvider, localeForLanguageTag } from "@kipivo/i18n";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { getLocales } from "expo-localization";
import { Stack } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { Platform } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { apiUrl, getMobileSession } from "../auth";
import { MobileAuthContext } from "../auth-session";
import { Session } from "../session";
import { useTheme } from "../theme";
import { Action, Body, Pending, Screen, useCopy } from "../ui";

export default function Layout() {
  const initialLocale = localeForLanguageTag(getLocales()[0]?.languageTag);
  return (
    <SafeAreaProvider>
      <LocaleProvider initialLocale={initialLocale}>
        {apiUrl ? <AuthLayout /> : <Configuration />}
      </LocaleProvider>
    </SafeAreaProvider>
  );
}

function Configuration() {
  const t = useCopy();
  return (
    <Screen>
      <Body tone="danger">{t("mobile.configError")}</Body>
    </Screen>
  );
}

function AuthLayout() {
  const [session, setSession] = useState<"loading" | "error" | { userId: string | null }>(
    "loading",
  );
  const [cleanupFailed, setCleanupFailed] = useState(false);
  const t = useCopy();
  const reload = useCallback(async () => {
    setSession("loading");
    try {
      const current = await getMobileSession();
      setSession({ userId: current?.user.id ?? null });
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
        <Body tone="danger">{t("mobile.loginError")}</Body>
        <Action label={t("mobile.retry")} onPress={() => void reload()} />
      </Screen>
    );
  return (
    <MobileAuthContext.Provider
      value={{
        reload,
        cleanupFailed,
        signedOut(failed) {
          setCleanupFailed(failed);
          setSession({ userId: null });
        },
      }}
    >
      {session.userId ? <SignedIn key={session.userId} /> : <Routes signedIn={false} />}
    </MobileAuthContext.Provider>
  );
}

function SignedIn() {
  const [cache] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: 1 } } }));
  return (
    <QueryClientProvider client={cache}>
      <Session>
        <Routes signedIn />
      </Session>
    </QueryClientProvider>
  );
}

function Routes({ signedIn }: { signedIn: boolean }) {
  const t = useCopy();
  const theme = useTheme();
  return (
    <Stack
      screenOptions={{
        contentStyle: { backgroundColor: theme.canvas },
        headerStyle: { backgroundColor: theme.panel },
        headerTintColor: theme.accent,
        headerBackButtonDisplayMode: "minimal",
      }}
    >
      <Stack.Protected guard={signedIn}>
        <Stack.Screen name="index" options={{ title: "Kipivo" }} />
        <Stack.Screen
          name="bots/index"
          options={{ title: t("bot.title"), headerLargeTitleEnabled: Platform.OS === "ios" }}
        />
        <Stack.Screen name="bots/[botId]" options={{ title: t("bot.title") }} />
        <Stack.Screen
          name="bots/[botId]/settings/index"
          options={{ title: t("botSettings.title") }}
        />
        <Stack.Screen
          name="bots/[botId]/settings/[section]"
          options={{ title: t("botSettings.title") }}
        />
        <Stack.Screen name="projects/[projectId]" options={{ title: t("mobile.tasks") }} />
        <Stack.Screen name="tasks/[taskId]" options={{ title: t("mobile.runs") }} />
        <Stack.Screen name="runs/[runId]" options={{ title: t("mobile.run") }} />
        <Stack.Screen
          name="dispatch"
          options={{ title: t("mobile.dispatch"), presentation: "modal" }}
        />
      </Stack.Protected>
      <Stack.Protected guard={!signedIn}>
        <Stack.Screen name="sign-in" options={{ title: "Kipivo" }} />
      </Stack.Protected>
    </Stack>
  );
}
