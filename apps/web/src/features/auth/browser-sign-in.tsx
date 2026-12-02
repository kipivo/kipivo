import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { Button, Input, Notice } from "@kipivo/ui";
import { useEffect, useState, type FormEvent } from "react";
import { z } from "zod";
import { authRequest, AuthRequestError, useBrowserSession } from "./auth";
import { BrowserFactorChallenge, signInWithPasskey, TurnstileWidget } from "./browser-factors";
import { AuthHeading, Landing } from "../../layouts/landing";

const providerConfig = z.object({
  emailPassword: z.literal(true),
  github: z.boolean(),
  allowSignup: z.boolean(),
  devLogin: z.boolean(),
  passwordReset: z.boolean(),
  turnstileSiteKey: z.string().optional(),
});

export function BrowserSignIn({ heading }: { heading?: string } = {}) {
  const locale = useLocale();
  return (
    <Landing locale={locale}>
      <BrowserSignInFields heading={heading} />
    </Landing>
  );
}

export function BrowserSignInFields({
  heading,
  redirectTo,
}: { heading?: string; redirectTo?: string } = {}) {
  const locale = useLocale();
  const session = useBrowserSession();
  return (
    <div className="grid gap-4">
      <AuthHeading>{heading ?? m.publicConsole({}, { locale })}</AuthHeading>
      {session === "loading" ? (
        <Notice>{m.publicCheckingSession({}, { locale })}</Notice>
      ) : session === "error" ? (
        <Notice retry={() => window.location.reload()}>
          {m.publicUnreachable({}, { locale })}
        </Notice>
      ) : (
        <SignInOptions redirectTo={redirectTo} />
      )}
    </div>
  );
}

function SignInOptions({ redirectTo }: { redirectTo?: string }) {
  const locale = useLocale();
  const [providers, setProviders] = useState<z.infer<typeof providerConfig> | "error">();
  const [register, setRegister] = useState(false);
  const [pending, setPending] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [challenge, setChallenge] = useState(false);
  const [captcha, setCaptcha] = useState("");
  const [captchaAttempt, setCaptchaAttempt] = useState(0);
  const [error, setError] = useState<ReturnType<typeof signInError>>();
  useEffect(() => {
    let active = true;
    void authRequest("kipivo/factor-challenge")
      .then(({ pending }) => {
        if (active && pending) setChallenge(true);
      })
      .catch(() => undefined);
    void authRequest("providers")
      .then(providerConfig.parse)
      .then(
        (config) => {
          if (active) setProviders(config);
        },
        () => {
          if (active) setProviders("error");
        },
      );
    return () => {
      active = false;
    };
  }, []);

  async function submit(action: () => Promise<void>) {
    setError(undefined);
    setPending(true);
    try {
      await action();
    } catch (cause) {
      setError(() => signInError(cause));
      setPending(false);
    }
  }

  function finishSignIn() {
    if (redirectTo) window.location.assign(redirectTo);
    else window.location.reload();
  }

  function email(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const address = String(form.get("email") ?? "").trim();
    const password = String(form.get("password") ?? "");
    void submit(async () => {
      const result = await authRequest(
        register ? "sign-up/email" : "sign-in/email",
        {
          email: address,
          password,
          ...(register && { name: address.split("@")[0] }),
        },
        captcha ? { "x-captcha-response": captcha } : undefined,
      ).finally(() => {
        setCaptcha("");
        setCaptchaAttempt((value) => value + 1);
      });
      if (result.twoFactorRedirect) {
        setChallenge(true);
        setPending(false);
        return;
      }
      finishSignIn();
    });
  }

  if (challenge) return <BrowserFactorChallenge redirectTo={redirectTo} />;
  if (!providers) return <Notice>{m.publicCheckingSession({}, { locale })}</Notice>;
  if (providers === "error")
    return (
      <Notice retry={() => window.location.reload()}>{m.publicUnreachable({}, { locale })}</Notice>
    );

  return (
    <>
      <form className="grid gap-2.5" method="post" onSubmit={email} aria-busy={pending}>
        <label className="text-sm font-medium" htmlFor="auth-email">
          {m.publicEmail({}, { locale })}
        </label>
        <Input
          id="auth-email"
          name="email"
          type="email"
          autoComplete="email"
          spellCheck={false}
          required
        />
        <div className="flex flex-wrap items-center justify-between gap-x-2">
          <label className="text-sm font-medium" htmlFor="auth-password">
            {m.publicPassword({}, { locale })}
          </label>
          <button
            type="button"
            className="text-sm underline underline-offset-4"
            aria-controls="auth-password"
            aria-pressed={showPassword}
            onClick={() => setShowPassword((value) => !value)}
          >
            {m.publicShowPassword({}, { locale })}
          </button>
        </div>
        <Input
          key={register ? "new" : "current"}
          id="auth-password"
          name="password"
          type={showPassword ? "text" : "password"}
          autoComplete={register ? "new-password" : "current-password"}
          minLength={register ? 12 : undefined}
          aria-describedby={register ? "auth-password-hint" : undefined}
          required
        />
        {register && (
          <p id="auth-password-hint" className="text-sm text-muted-foreground">
            {m.publicPasswordLength({}, { locale })}
          </p>
        )}
        {providers.turnstileSiteKey && (
          <TurnstileWidget
            key={captchaAttempt}
            siteKey={providers.turnstileSiteKey}
            onToken={setCaptcha}
          />
        )}
        <Button
          type="submit"
          variant="primary"
          className="mt-1.5"
          disabled={pending || (!!providers.turnstileSiteKey && !captcha)}
        >
          {register ? m.publicCreateAccount({}, { locale }) : m.publicEmailSignIn({}, { locale })}
        </Button>
      </form>
      {!register && providers.passwordReset && (
        <a href="/forgot-password" className="text-sm underline underline-offset-4">
          {m.authForgot({}, { locale })}
        </a>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error({}, { locale })}
        </p>
      )}
      {providers.allowSignup && (
        <Button
          disabled={pending}
          onClick={() => {
            setError(undefined);
            setShowPassword(false);
            setRegister(!register);
          }}
        >
          {register
            ? m.publicUseExistingAccount({}, { locale })
            : m.publicCreateAccount({}, { locale })}
        </Button>
      )}
      {!register && typeof PublicKeyCredential !== "undefined" && (
        <Button
          disabled={pending}
          onClick={() =>
            void submit(async () => {
              await signInWithPasskey();
              finishSignIn();
            })
          }
        >
          {m.authPasskey({}, { locale })}
        </Button>
      )}
      {providers.github && (
        <Button
          disabled={pending}
          onClick={() =>
            void submit(async () => {
              const result = await authRequest("sign-in/social", {
                provider: "github",
                callbackURL: redirectTo
                  ? new URL(redirectTo, window.location.origin).href
                  : window.location.href,
              });
              const destination = new URL(result.url);
              if (destination.origin !== "https://github.com")
                throw new Error("Invalid OAuth destination");
              window.location.assign(destination);
            })
          }
        >
          {m.publicGitHub({}, { locale })}
        </Button>
      )}
      {providers.devLogin && (
        <form
          className="grid gap-2 border-t border-border pt-4"
          method="post"
          onSubmit={(event) => {
            event.preventDefault();
            const username = new FormData(event.currentTarget).get("username");
            void submit(async () => {
              await authRequest("dev-login", { username });
              finishSignIn();
            });
          }}
        >
          <label className="text-sm font-medium" htmlFor="dev-username">
            {m.publicDevUsername({}, { locale })}
          </label>
          <Input
            id="dev-username"
            name="username"
            autoComplete="username"
            required
            maxLength={32}
          />
          <Button type="submit" disabled={pending}>
            {m.publicDevLogin({}, { locale })}
          </Button>
        </form>
      )}
    </>
  );
}

function signInError(error: unknown) {
  if (error instanceof AuthRequestError) {
    if (error.code?.startsWith("CAPTCHA_")) return m.authCaptchaFailed;
    if (error.status === 429) return m.publicAuthRateLimited;
    if (error.code === "PASSWORD_TOO_SHORT") return m.publicPasswordLength;
    if (error.code === "SIGNUP_DISABLED") return m.publicSignupDisabled;
    if (error.code === "SIGNUP_EMAIL_NOT_ALLOWED") return m.publicSignupEmailNotAllowed;
    if (error.code === "INVALID_EMAIL_OR_PASSWORD") return m.publicInvalidCredentials;
    if (
      error.code === "USER_ALREADY_EXISTS" ||
      error.code === "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL"
    )
      return m.publicAccountExists;
  }
  return m.publicSignInError;
}
