import { useLocale } from "@kipivo/i18n";
import { mobileOnboardingStep } from "@kipivo/i18n/messages";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { Modal, ScrollView, StyleSheet, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { usePreferences } from "./preferences";
import { onboardingStep, onboardingSteps, shouldShowOnboarding } from "./preferences-model";
import { useTheme } from "./theme";
import { Action, Body, Heading, NativeIcon, useCopy } from "./ui";

const steps = [
  { icon: "forum", title: "mobile.onboardingWelcome", detail: "mobile.onboardingWelcomeDetail" },
  { icon: "send", title: "mobile.onboardingDispatch", detail: "mobile.onboardingDispatchDetail" },
  { icon: "devices", title: "mobile.onboardingReview", detail: "mobile.onboardingReviewDetail" },
] as const;

const ReplayContext = createContext(() => {});
export const useReplayOnboarding = () => useContext(ReplayContext);

export function OnboardingProvider({ children }: { children: ReactNode }) {
  const [step, setStep] = useState<number | null>(null);
  const { preferences, loaded, update } = usePreferences();
  const t = useCopy();
  const locale = useLocale();
  const theme = useTheme();

  useEffect(() => {
    if (shouldShowOnboarding(preferences, loaded)) setStep(onboardingStep(null, "open"));
  }, [loaded, preferences.onboardingSeen]);

  function advance(action: "next" | "skip") {
    const next = onboardingStep(step, action);
    setStep(next);
    if (next === null && !preferences.onboardingSeen) update({ onboardingSeen: true });
  }

  const page = step === null ? undefined : steps[step];
  return (
    <ReplayContext.Provider value={() => setStep(onboardingStep(null, "open"))}>
      {children}
      {page && step !== null && (
        <Modal visible animationType="fade" onRequestClose={() => advance("skip")}>
          <SafeAreaView style={{ flex: 1, backgroundColor: theme.canvas }}>
            <View style={styles.toolbar}>
              <Action
                label={t("mobile.onboardingSkip")}
                kind="secondary"
                onPress={() => advance("skip")}
              />
            </View>
            <ScrollView contentContainerStyle={styles.content}>
              <View style={[styles.icon, { backgroundColor: theme.panel }]}>
                <NativeIcon name={page.icon} size={40} />
              </View>
              <Heading>{t(page.title)}</Heading>
              <Body tone="muted">{t(page.detail)}</Body>
            </ScrollView>
            <View style={styles.footer}>
              <Body tone="muted">
                {mobileOnboardingStep({ step: step + 1, total: onboardingSteps }, { locale })}
              </Body>
              <Action
                label={t(
                  step + 1 === onboardingSteps ? "mobile.onboardingStart" : "mobile.onboardingNext",
                )}
                onPress={() => advance("next")}
              />
            </View>
          </SafeAreaView>
        </Modal>
      )}
    </ReplayContext.Provider>
  );
}

const styles = StyleSheet.create({
  toolbar: { alignItems: "flex-end", paddingHorizontal: 20, paddingTop: 8 },
  content: {
    flexGrow: 1,
    justifyContent: "center",
    padding: 24,
    gap: 16,
    maxWidth: 540,
    width: "100%",
    alignSelf: "center",
  },
  icon: { width: 80, height: 80, borderRadius: 18, alignItems: "center", justifyContent: "center" },
  footer: { gap: 12, padding: 20, maxWidth: 540, width: "100%", alignSelf: "center" },
});
