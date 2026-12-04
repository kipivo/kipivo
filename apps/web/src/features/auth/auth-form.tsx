import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { Button, Input, Notice } from "@kipivo/ui";
import { Alert02Icon, CheckmarkCircle02Icon, Icon, Shield01Icon } from "@kipivo/ui/icons";
import { useEffect, useId, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { authRequest, AuthRequestError } from "./auth";
import { TurnstileWidget } from "./turnstile";

export function AuthUnavailable() {
  const { t } = useLocale();
  return (
    <Notice retry={() => window.location.reload()} retryLabel={t(m.commonTryAgain)}>
      {t(m.publicUnreachable)}
    </Notice>
  );
}

export function AuthLoadingSkeleton() {
  const { t } = useLocale();
  return (
    <div className="grid gap-4">
      <div className="grid gap-1.5">
        <div className="h-4 w-16 rounded bg-muted motion-safe:animate-pulse" />
        <div className="h-10 w-full rounded-control bg-muted motion-safe:animate-pulse" />
      </div>
      <div className="grid gap-1.5">
        <div className="h-4 w-20 rounded bg-muted motion-safe:animate-pulse" />
        <div className="h-10 w-full rounded-control bg-muted motion-safe:animate-pulse" />
      </div>
      <div className="h-10 w-full rounded-control bg-muted motion-safe:animate-pulse" />
      <p className="text-center text-xs text-muted-foreground" role="status">
        {t(m.publicCheckingSession)}
      </p>
    </div>
  );
}

export function AuthEmailField() {
  const { t } = useLocale();
  return (
    <label className="grid gap-1.5 text-sm font-medium text-foreground">
      <span>{t(m.publicEmail)}</span>
      <Input
        name="email"
        type="email"
        autoComplete="email"
        spellCheck={false}
        className="text-base outline-none sm:text-sm"
        required
      />
    </label>
  );
}

function EyeIcon({ visible }: { visible: boolean }) {
  return visible ? (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-4"
      aria-hidden="true"
    >
      <path d="M3 3l18 18" />
      <path d="M10.58 10.58a2 2 0 0 0 2.83 2.83" />
      <path d="M9.88 5.09A10.94 10.94 0 0 1 12 4.9c5.25 0 9.27 3.11 10.5 7.1a11.77 11.77 0 0 1-3.17 4.92" />
      <path d="M6.61 6.61A11.83 11.83 0 0 0 1.5 12c1.23 3.99 5.25 7.1 10.5 7.1 1.61 0 3.13-.3 4.5-.84" />
    </svg>
  ) : (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-4"
      aria-hidden="true"
    >
      <path d="M1.5 12C2.73 8.01 6.75 4.9 12 4.9s9.27 3.11 10.5 7.1c-1.23 3.99-5.25 7.1-10.5 7.1S2.73 15.99 1.5 12Z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

function GitHubMark() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className="size-4 shrink-0" aria-hidden="true">
      <path d="M12 2C6.48 2 2 6.58 2 12.23c0 4.52 2.87 8.35 6.84 9.7.5.1.68-.22.68-.49 0-.24-.01-.88-.01-1.73-2.78.62-3.37-1.37-3.37-1.37-.45-1.18-1.11-1.5-1.11-1.5-.91-.64.07-.63.07-.63 1 .07 1.53 1.06 1.53 1.06.9 1.57 2.35 1.12 2.92.86.09-.67.35-1.12.64-1.38-2.22-.26-4.56-1.14-4.56-5.08 0-1.12.39-2.04 1.03-2.76-.1-.26-.45-1.31.1-2.72 0 0 .84-.28 2.75 1.05A9.38 9.38 0 0 1 12 6.84c.85 0 1.71.12 2.51.35 1.91-1.33 2.75-1.05 2.75-1.05.55 1.41.2 2.46.1 2.72.64.72 1.03 1.64 1.03 2.76 0 3.95-2.34 4.82-4.57 5.07.36.32.68.94.68 1.9 0 1.37-.01 2.48-.01 2.82 0 .27.18.6.69.49A10.22 10.22 0 0 0 22 12.23C22 6.58 17.52 2 12 2Z" />
    </svg>
  );
}

type PasswordInput = Omit<ComponentProps<typeof Input>, "type" | "id">;

export function PasswordField({
  label,
  labelAction,
  className = "",
  ...input
}: PasswordInput & { label: string; labelAction?: ReactNode }) {
  const { t } = useLocale();
  const id = useId();
  const [visible, setVisible] = useState(false);
  const toggleLabel = t(visible ? m.authHidePassword : m.publicShowPassword);

  return (
    <div className="grid gap-1.5">
      <div className="flex items-center justify-between gap-3">
        <label className="text-sm font-medium text-foreground" htmlFor={id}>
          {label}
        </label>
        {labelAction}
      </div>
      <div className="relative flex items-center">
        <Input
          className={`pe-10 text-base outline-none sm:text-sm ${className}`}
          {...input}
          id={id}
          type={visible ? "text" : "password"}
        />
        <button
          type="button"
          aria-label={toggleLabel}
          title={toggleLabel}
          aria-pressed={visible}
          aria-controls={id}
          onClick={() => setVisible(!visible)}
          className="absolute end-1.5 grid size-8 place-items-center rounded-[6px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          <EyeIcon visible={visible} />
        </button>
      </div>
    </div>
  );
}

export function NewPasswordFields({ label }: { label: string }) {
  const { t } = useLocale();
  const hintId = useId();
  const matchId = useId();
  const confirmation = useRef<HTMLInputElement>(null);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const lengthMet = password.length >= 12;
  const progress = Math.min(100, Math.round((password.length / 12) * 100));
  const mismatch = confirm.length > 0 && confirm !== password;
  const mismatchMessage = mismatch ? t(m.authPasswordMismatch) : "";
  useEffect(() => {
    confirmation.current?.setCustomValidity(mismatchMessage);
  }, [mismatchMessage]);

  return (
    <>
      <div className="grid gap-2">
        <PasswordField
          label={label}
          name="password"
          autoComplete="new-password"
          minLength={12}
          maxLength={128}
          required
          aria-describedby={hintId}
          value={password}
          onChange={(event) => setPassword(event.currentTarget.value)}
        />
        <div className="grid gap-1.5">
          <div className="h-1 w-full overflow-hidden rounded-full bg-muted" aria-hidden="true">
            <div
              className={`h-full rounded-full motion-safe:transition-[width] motion-safe:duration-150 ${
                lengthMet ? "bg-success" : "bg-accent-foreground/75"
              }`}
              style={{ width: `${progress}%` }}
            />
          </div>
          <p
            id={hintId}
            aria-live="polite"
            className={`inline-flex items-center gap-1.5 text-xs ${
              lengthMet ? "font-medium text-success" : "text-muted-foreground"
            }`}
          >
            {lengthMet && <Icon icon={CheckmarkCircle02Icon} size={14} aria-hidden />}
            <span>{t(lengthMet ? m.authPasswordLengthMet : m.publicPasswordLength)}</span>
          </p>
        </div>
      </div>
      <div className="grid gap-1.5">
        <PasswordField
          ref={confirmation}
          label={t(m.authConfirmPassword)}
          name="confirmation"
          autoComplete="new-password"
          maxLength={128}
          required
          value={confirm}
          onChange={(event) => setConfirm(event.currentTarget.value)}
          aria-invalid={mismatch || undefined}
          aria-describedby={matchId}
        />
        <p
          id={matchId}
          aria-live="polite"
          className="empty:hidden text-xs font-medium text-destructive"
        >
          {mismatchMessage}
        </p>
      </div>
    </>
  );
}

export function useCaptcha(siteKey?: string) {
  const [token, setToken] = useState("");
  const [attempt, setAttempt] = useState(0);
  return {
    widget: siteKey && <TurnstileWidget key={attempt} siteKey={siteKey} onToken={setToken} />,
    required: !!siteKey && !token,
    headers: token ? { "x-captcha-response": token } : undefined,
    reset() {
      if (!siteKey) return;
      setToken("");
      setAttempt((value) => value + 1);
    },
  };
}

export function AuthError({ error }: { error?: string }) {
  if (!error) return null;
  return (
    <div className="flex items-start gap-2.5 rounded-control border border-destructive/25 bg-destructive/8 px-3.5 py-2.5 text-sm text-destructive">
      <Icon icon={Alert02Icon} size={16} aria-hidden className="mt-0.5 shrink-0" />
      <p role="alert" className="min-w-0 leading-snug">
        {error}
      </p>
    </div>
  );
}

export function AuthSuccess({ children }: { children: ReactNode }) {
  return (
    <div className="flex items-start gap-2.5 rounded-control border border-success/25 bg-success-soft px-3.5 py-3 text-sm text-success">
      <Icon icon={CheckmarkCircle02Icon} size={16} aria-hidden className="mt-0.5 shrink-0" />
      <p role="status" className="min-w-0 leading-snug">
        {children}
      </p>
    </div>
  );
}

export function AuthDivider() {
  const { t } = useLocale();
  return (
    <div className="flex items-center gap-3 text-xs text-muted-foreground">
      <span className="h-px flex-1 bg-border" aria-hidden />
      <span>{t(m.authAlternativeMethods)}</span>
      <span className="h-px flex-1 bg-border" aria-hidden />
    </div>
  );
}

export function useAuthAction(fallback = m.publicSignInError) {
  const { t } = useLocale();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<typeof m.publicSignInError>();

  async function submit(action: () => Promise<void>) {
    if (pending) return;
    setError(undefined);
    setPending(true);
    try {
      await action();
    } catch (cause) {
      setError(() => authError(cause) ?? fallback);
    } finally {
      setPending(false);
    }
  }

  return { pending, error: error && t(error), submit };
}

function authError(error: unknown) {
  if (!(error instanceof AuthRequestError)) return;
  if (error.code?.startsWith("CAPTCHA_")) return m.authCaptchaFailed;
  if (error.status === 429) return m.publicAuthRateLimited;
  switch (error.code) {
    case "PASSWORD_TOO_SHORT":
      return m.publicPasswordLength;
    case "SIGNUP_DISABLED":
      return m.publicSignupDisabled;
    case "SIGNUP_EMAIL_NOT_ALLOWED":
      return m.publicSignupEmailNotAllowed;
    case "INVALID_EMAIL_OR_PASSWORD":
      return m.publicInvalidCredentials;
    case "USER_ALREADY_EXISTS":
    case "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL":
      return m.publicAccountExists;
  }
}

export function PasskeyAuthButton({ pending, onClick }: { pending: boolean; onClick: () => void }) {
  const { t } = useLocale();
  return (
    <Button className="w-full" disabled={pending} onClick={onClick}>
      <Icon icon={Shield01Icon} size={16} aria-hidden className="text-muted-foreground" />
      {t(m.authPasskey)}
    </Button>
  );
}

export function GitHubAuth({
  pending,
  onClick,
  divider = true,
}: {
  pending: boolean;
  onClick: () => void;
  divider?: boolean;
}) {
  const { t } = useLocale();
  return (
    <div className="grid gap-3">
      {divider && <AuthDivider />}
      <Button className="w-full" disabled={pending} onClick={onClick}>
        <GitHubMark />
        {t(m.publicGitHub)}
      </Button>
    </div>
  );
}

export async function signInWithGitHub(callback?: string) {
  const callbackURL = new URL(callback ?? window.location.href, window.location.origin).href;
  const result = await authRequest("sign-in/social", { provider: "github", callbackURL });
  const destination = new URL(result.url);
  if (destination.origin !== "https://github.com") throw new Error("Invalid OAuth destination");
  window.location.assign(destination);
}

export async function signInWithPasskey() {
  const { startAuthentication } = await import("@simplewebauthn/browser");
  const optionsJSON = await authRequest("passkey/generate-authenticate-options");
  const response = await startAuthentication({ optionsJSON });
  await authRequest("passkey/verify-authentication", { response });
}
