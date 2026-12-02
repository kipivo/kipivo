import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { useState } from "react";
import { signInWithBrowser } from "../auth";
import { useMobileAuth } from "../auth-session";
import { Action, Body, Screen, Section } from "../ui";

export default function SignIn() {
  const { t } = useLocale();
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
        <Action disabled={busy} label={t(m.mobileLogin)} onPress={() => void signIn()} />
        {cleanupFailed && <Body tone="danger">{t(m.mobileLogoutCleanupError)}</Body>}
        {failed && <Body tone="danger">{t(m.mobileLoginError)}</Body>}
      </Section>
    </Screen>
  );
}
