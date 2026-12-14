import { Alert, Badge, BrandMark, Button } from "@kipivo/ui/web";
import { useNavigate } from "@tanstack/react-router";

import { NativeConsent } from "./native-consent";
import { EmailCredentials } from "./email-credentials";
import { MagicLinkVerification } from "./magic-link-verification";

import { useAuthForm, type AuthFormProps } from "./use-auth-form";

export function AuthForm(props: AuthFormProps) {
  const navigate = useNavigate();
  const state = useAuthForm(props);
  const {
    checkingSession,
    existingSession,
    nativeSurface,
    missingPkce,
    resetSuccess,
    switching,
    handleSwitchAccount,
    t,
    surface,
    method,
    busy,
    changeMethod,
    methods,
    heading,
    subtitle,
    magicPendingEmail,
    consent,
    credentials,
    verification,
  } = state;

  if (checkingSession && nativeSurface) {
    return (
      <div className="mx-auto flex max-w-[440px] flex-col gap-4">
        <section className="rounded-panel border border-border bg-card p-6 shadow-card sm:p-7">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold tracking-tight">
              <BrandMark />
              Kipivo
            </div>
            <Badge tone="info" dot>
              {surface}
            </Badge>
          </div>
          <h1 className="mt-5 text-lg font-semibold tracking-tight">
            {t("auth.authorize", { surface })}
          </h1>
          <p className="mt-2 text-xs text-muted-foreground" role="status">
            {t("auth.checking")}
          </p>
        </section>
      </div>
    );
  }

  if (!checkingSession && existingSession && nativeSurface) {
    return consent && <NativeConsent {...consent} />;
  }

  if (!checkingSession && existingSession && !nativeSurface) {
    return (
      <div className="mx-auto flex max-w-[440px] flex-col gap-4">
        <section className="space-y-4 rounded-panel border border-border bg-card p-6 shadow-card sm:p-7">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-semibold tracking-tight">
              <BrandMark />
              Kipivo
            </div>
            <Badge tone="success" dot>
              {t("auth.signedIn")}
            </Badge>
          </div>
          <div className="space-y-1">
            <h1 className="text-lg font-semibold tracking-tight">
              {t("auth.alreadySignedInTitle")}
            </h1>
            <p className="text-xs leading-5 text-muted-foreground">
              {t.rich(
                "auth.alreadySignedInText",
                { strong: (chunks) => <strong className="text-foreground">{chunks}</strong> },
                { email: existingSession.user.email },
              )}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <Button size="sm" variant="primary" onClick={() => void navigate({ to: "/devices" })}>
              {t("auth.manageDevices")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              loading={switching}
              disabled={switching}
              onClick={() => void handleSwitchAccount()}
            >
              {switching ? t("auth.switching") : t("auth.switch")}
            </Button>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="mx-auto flex max-w-[440px] flex-col gap-4">
      {nativeSurface && (
        <div className="flex items-center justify-between rounded-panel border border-border bg-card px-4 py-2.5 text-xs">
          <Badge tone="info" dot>
            {t("auth.authorize", { surface })}
          </Badge>
          <span className="text-muted-foreground">{t("auth.loopback")}</span>
        </div>
      )}
      {missingPkce && (
        <Alert tone="error" className="text-xs">
          {t("auth.missingPkce")}
        </Alert>
      )}
      {resetSuccess && (
        <Alert tone="info" className="text-xs">
          {t("auth.resetSuccess")}
        </Alert>
      )}
      <section
        data-slot="auth-card"
        data-variant="card"
        className="rounded-panel border border-border bg-card p-5 shadow-card sm:p-7"
      >
        <div className="flex items-center gap-2 text-sm font-semibold tracking-tight">
          <BrandMark />
          Kipivo
        </div>
        <div
          className="mt-4 grid grid-cols-3 gap-0.5 rounded-panel bg-muted p-0.5"
          role="group"
          aria-label={t("auth.mode")}
        >
          {(["signin", "signup", "magic"] as const).map((id) => (
            <button
              key={id}
              type="button"
              aria-pressed={method === id}
              disabled={busy}
              className="h-8 cursor-pointer truncate rounded-control px-1.5 text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-xs"
              onClick={() => changeMethod(id)}
            >
              {methods[id].label}
            </button>
          ))}
        </div>
        <h1 className="mt-5 text-lg font-semibold tracking-tight">{heading}</h1>
        <p className="mt-1 text-xs leading-5 text-muted-foreground">{subtitle}</p>
        {magicPendingEmail === null ? (
          <EmailCredentials {...credentials} />
        ) : (
          <MagicLinkVerification {...verification} />
        )}
        <p className="mt-4 text-center text-[11px] leading-4 text-muted-foreground">
          {t("auth.privacy")}
        </p>
      </section>
    </div>
  );
}
