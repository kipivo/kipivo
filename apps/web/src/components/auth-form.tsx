import { Badge } from "@kipivo/ui/web";

import { NativeConsent } from "./native-consent";
import { EmailCredentials } from "./email-credentials";
import { MagicLinkVerification } from "./magic-link-verification";

import { useAuthForm, type AuthFormProps } from "./use-auth-form";
export function AuthForm(props: AuthFormProps) {
  const state = useAuthForm(props);
  const {
    checkingSession,
    existingSession,
    nativeSurface,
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
  if (!checkingSession && existingSession && nativeSurface) {
    return consent && <NativeConsent {...consent} />;
  }
  return (
    <div className="mx-auto flex max-w-[440px] flex-col gap-4">
      {nativeSurface && (
        <div className="flex items-center justify-between rounded-lg border border-border bg-card px-4 py-2.5 text-xs">
          <Badge tone="info" dot>
            {t("auth.authorize", { surface })}
          </Badge>
          <span className="text-muted-foreground">{t("auth.loopback")}</span>
        </div>
      )}
      <section
        data-slot="auth-card"
        data-variant="card"
        className="rounded-panel border border-border bg-card p-5 shadow-card sm:p-7"
      >
        <div className="flex items-center gap-2 text-sm font-semibold tracking-tight">
          <span
            aria-hidden="true"
            className="grid size-5 grid-cols-2 gap-0.5 rounded bg-foreground p-1 text-background"
          >
            <span className="rounded-[1px] bg-current" />
            <span className="rounded-[1px] bg-current opacity-40" />
            <span className="rounded-[1px] bg-current opacity-40" />
            <span className="rounded-[1px] bg-current" />
          </span>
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
              className="h-8 cursor-pointer whitespace-nowrap rounded-control px-1 text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-xs"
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
