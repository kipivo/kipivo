import { useState } from "react";
import { authClient } from "../auth";
import { Action, Body, Screen, Section, useCopy } from "../ui";

export default function SignIn() {
  const t = useCopy();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function signIn() {
    setBusy(true);
    setFailed(false);
    try {
      const result = await authClient.signIn.social({
        provider: "github",
        callbackURL: "kipivo-mobile://sign-in",
      });
      setFailed(!!result.error);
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
        {failed && <Body tone="danger">{t("mobile.loginError")}</Body>}
      </Section>
    </Screen>
  );
}
