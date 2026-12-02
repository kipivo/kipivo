import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { Button, Input, Notice } from "@kipivo/ui";
import { useEffect, useId, useRef, useState, type ComponentProps } from "react";
import { authRequest, AuthRequestError } from "./auth";
import { TurnstileWidget } from "./turnstile";

export function AuthUnavailable() {
  const locale = useLocale();
  return (
    <Notice retry={() => window.location.reload()} retryLabel={m.commonTryAgain({}, { locale })}>
      {m.publicUnreachable({}, { locale })}
    </Notice>
  );
}

export function AuthEmailField() {
  const locale = useLocale();
  return (
    <label className="grid gap-1.5 text-sm font-medium">
      {m.publicEmail({}, { locale })}
      <Input
        name="email"
        type="email"
        autoComplete="email"
        spellCheck={false}
        className="text-base"
        required
      />
    </label>
  );
}

type PasswordInput = Omit<ComponentProps<typeof Input>, "type" | "id">;

export function PasswordField({ label, ...input }: PasswordInput & { label: string }) {
  const locale = useLocale();
  const id = useId();
  const [visible, setVisible] = useState(false);
  return (
    <div className="grid gap-1">
      <div className="flex items-center justify-between gap-3">
        <label className="text-sm font-medium" htmlFor={id}>
          {label}
        </label>
        <Button
          size="sm"
          variant="ghost"
          className="-me-1.5 font-medium text-accent-foreground"
          aria-controls={id}
          onClick={() => setVisible(!visible)}
        >
          {(visible ? m.authHidePassword : m.publicShowPassword)({}, { locale })}
        </Button>
      </div>
      <Input className="text-base" {...input} id={id} type={visible ? "text" : "password"} />
    </div>
  );
}

export function NewPasswordFields({ label }: { label: string }) {
  const locale = useLocale();
  const hintId = useId();
  const matchId = useId();
  const confirmation = useRef<HTMLInputElement>(null);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const mismatch = confirm.length > 0 && confirm !== password;
  const mismatchMessage = mismatch ? m.authPasswordMismatch({}, { locale }) : "";
  useEffect(() => {
    confirmation.current?.setCustomValidity(mismatchMessage);
  }, [mismatchMessage]);

  return (
    <>
      <div className="grid gap-1.5">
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
        <p
          id={hintId}
          aria-live="polite"
          className={`text-sm ${password.length >= 12 ? "text-success" : "text-muted-foreground"}`}
        >
          {(password.length >= 12 ? m.authPasswordLengthMet : m.publicPasswordLength)(
            {},
            { locale },
          )}
        </p>
      </div>
      <div className="grid gap-1.5">
        <PasswordField
          ref={confirmation}
          label={m.authConfirmPassword({}, { locale })}
          name="confirmation"
          autoComplete="new-password"
          maxLength={128}
          required
          value={confirm}
          onChange={(event) => setConfirm(event.currentTarget.value)}
          aria-invalid={mismatch || undefined}
          aria-describedby={matchId}
        />
        <p id={matchId} aria-live="polite" className="empty:hidden text-sm text-destructive">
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
  return error ? (
    <p role="alert" className="text-sm text-destructive">
      {error}
    </p>
  ) : null;
}

export function useAuthAction(fallback = m.publicSignInError) {
  const locale = useLocale();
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

  return { pending, error: error?.({}, { locale }), submit };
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

export function GitHubAuth({
  pending,
  onClick,
  divider = true,
}: {
  pending: boolean;
  onClick: () => void;
  divider?: boolean;
}) {
  const locale = useLocale();
  return (
    <div className="grid gap-3">
      {divider && (
        <div className="flex items-center gap-3 text-xs text-muted-foreground">
          <span className="h-px flex-1 bg-border" aria-hidden />
          {m.authAlternativeMethods({}, { locale })}
          <span className="h-px flex-1 bg-border" aria-hidden />
        </div>
      )}
      <Button disabled={pending} onClick={onClick}>
        {m.publicGitHub({}, { locale })}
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
