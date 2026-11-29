import { useState } from "react";
import { signInWithBrowser } from "../auth";
import { useMobileAuth } from "../auth-session";
import { Action, Body, Screen, Section, useCopy } from "../ui";

export default function SignIn() {
  const t = useCopy();
  const { reload, cleanupFailed } = useMobileAuth();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function signIn() {
    setBusy(true);
    setFailed(false);
    try {
      if (await signInWithBrowser()) await reload();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Screen>
      <Section>
        <Action disabled={busy} label={t("mobile.login")} onPress={() => void signIn()} />
        {cleanupFailed && <Body tone="danger">{t("mobile.logoutCleanupError")}</Body>}
        {failed && <Body tone="danger">{t("mobile.loginError")}</Body>}
      </Section>
    </Screen>
  );
}
