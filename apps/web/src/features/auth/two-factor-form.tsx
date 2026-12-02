import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { Button, Input } from "@kipivo/ui";
import { useState } from "react";
import { AuthHeading, authLink } from "../../layouts/auth-layout";
import { authRequest } from "./auth";
import { AuthError, AuthUnavailable, useAuthAction } from "./auth-form";
import { afterSignIn, authHref, type AuthContinuation } from "./auth-navigation";
import { hasFactorChallenge, useFactorChallenge } from "./factor-challenge";

export function TwoFactorPage({ search }: { search: AuthContinuation }) {
  const { t } = useLocale();
  const challenge = useFactorChallenge();
  const [expired, setExpired] = useState(false);
  const needsSignIn = challenge === false || expired;
  return (
    <>
      <AuthHeading>{t(m.authFactorTitle)}</AuthHeading>
      {needsSignIn ? (
        <>
          <p className="text-sm text-muted-foreground" role="status">
            {t(m.authFactorMissing)}
          </p>
          <a href={authHref("/sign-in", search)} className={`w-fit text-sm ${authLink}`}>
            {t(m.authBackToSignIn)}
          </a>
        </>
      ) : challenge === true ? (
        <TwoFactorForm
          onSuccess={() => window.location.replace(afterSignIn(search))}
          onExpired={() => setExpired(true)}
        />
      ) : challenge === "error" ? (
        <AuthUnavailable />
      ) : (
        <p className="text-sm text-muted-foreground" role="status">
          {t(m.publicCheckingSession)}
        </p>
      )}
    </>
  );
}

function TwoFactorForm({ onSuccess, onExpired }: { onSuccess: () => void; onExpired: () => void }) {
  const { t } = useLocale();
  const [recovery, setRecovery] = useState(false);
  const { pending, error, submit } = useAuthAction(m.authFactorInvalid);
  return (
    <form
      method="post"
      className="grid gap-3.5"
      aria-busy={pending}
      onSubmit={(event) => {
        event.preventDefault();
        const code = String(new FormData(event.currentTarget).get("code") ?? "").trim();
        void submit(async () => {
          try {
            await authRequest(
              recovery ? "two-factor/verify-backup-code" : "two-factor/verify-totp",
              {
                code,
              },
            );
          } catch (cause) {
            if ((await hasFactorChallenge().catch(() => undefined)) === false) onExpired();
            throw cause;
          }
          onSuccess();
        });
      }}
    >
      <label className="grid gap-1.5 text-sm font-medium">
        {t(recovery ? m.authFactorRecoveryCode : m.authFactorCode)}
        <Input
          key={String(recovery)}
          name="code"
          maxLength={recovery ? 32 : 6}
          pattern={recovery ? undefined : "[0-9]{6}"}
          required
          inputMode={recovery ? "text" : "numeric"}
          autoComplete={recovery ? "off" : "one-time-code"}
          autoCapitalize="none"
          spellCheck={false}
          aria-describedby={recovery ? undefined : "totp-hint"}
          className="text-base"
        />
      </label>
      {!recovery && (
        <p id="totp-hint" className="text-sm text-muted-foreground">
          {t(m.authFactorHint)}
        </p>
      )}
      <AuthError error={error} />
      <Button type="submit" variant="primary" disabled={pending}>
        {t(m.authFactorVerify)}
      </Button>
      <Button disabled={pending} onClick={() => setRecovery(!recovery)}>
        {t(recovery ? m.authFactorUseAuthenticator : m.authFactorUseRecovery)}
      </Button>
    </form>
  );
}
