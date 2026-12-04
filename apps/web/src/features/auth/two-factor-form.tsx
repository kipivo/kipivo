import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { Button, Input, Notice } from "@kipivo/ui";
import { Icon, Shield01Icon } from "@kipivo/ui/icons";
import { useState } from "react";
import { AuthFooterBand, AuthHeading, authLink } from "../../layouts/auth-layout";
import { authRequest } from "./auth";
import { AuthError, AuthLoadingSkeleton, AuthUnavailable, useAuthAction } from "./auth-form";
import { afterSignIn, authHref, type AuthContinuation } from "./auth-navigation";
import { hasFactorChallenge, useFactorChallenge } from "./factor-challenge";

export function TwoFactorPage({ search }: { search: AuthContinuation }) {
  const { t } = useLocale();
  const challenge = useFactorChallenge();
  const [expired, setExpired] = useState(false);
  const needsSignIn = challenge === false || expired;
  return (
    <>
      <AuthHeading icon={<Icon icon={Shield01Icon} size={20} aria-hidden />}>
        {t(m.authFactorTitle)}
      </AuthHeading>
      {needsSignIn ? (
        <>
          <Notice>{t(m.authFactorMissing)}</Notice>
          <AuthFooterBand>
            <a href={authHref("/sign-in", search)} className={authLink}>
              {t(m.authBackToSignIn)}
            </a>
          </AuthFooterBand>
        </>
      ) : challenge === true ? (
        <TwoFactorForm
          onSuccess={() => window.location.replace(afterSignIn(search))}
          onExpired={() => setExpired(true)}
        />
      ) : challenge === "error" ? (
        <AuthUnavailable />
      ) : (
        <AuthLoadingSkeleton />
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
      className="grid gap-4"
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
      <div className="grid gap-1.5">
        <label className="grid gap-1.5 text-sm font-medium text-foreground">
          <span>{t(recovery ? m.authFactorRecoveryCode : m.authFactorCode)}</span>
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
            placeholder={recovery ? undefined : "000000"}
            aria-describedby={recovery ? undefined : "totp-hint"}
            className={
              recovery
                ? "font-mono text-base outline-none sm:text-sm"
                : "ps-[calc(0.75rem+0.35em)] text-center font-mono text-lg tracking-[0.35em] tabular-nums outline-none"
            }
          />
        </label>
        {!recovery && (
          <p id="totp-hint" className="text-xs leading-relaxed text-muted-foreground">
            {t(m.authFactorHint)}
          </p>
        )}
      </div>
      <AuthError error={error} />
      <div className="grid gap-2">
        <Button type="submit" variant="primary" className="w-full" disabled={pending}>
          {t(m.authFactorVerify)}
        </Button>
        <Button
          variant="ghost"
          className="w-full text-muted-foreground hover:text-foreground"
          disabled={pending}
          onClick={() => setRecovery(!recovery)}
        >
          {t(recovery ? m.authFactorUseAuthenticator : m.authFactorUseRecovery)}
        </Button>
      </div>
    </form>
  );
}
