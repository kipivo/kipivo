import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { Button, Input } from "@kipivo/ui";
import type { FormEvent } from "react";
import { authLink } from "../../layouts/auth-layout";
import { authRequest } from "./auth";
import {
  AuthDivider,
  AuthEmailField,
  AuthError,
  GitHubAuth,
  PasskeyAuthButton,
  PasswordField,
  signInWithGitHub,
  signInWithPasskey,
  useAuthAction,
  useCaptcha,
} from "./auth-form";
import type { AuthProviders } from "./auth-providers";

export function SignInForm({
  providers,
  forgotHref,
  callback,
  onSuccess,
  onChallenge,
}: {
  providers: AuthProviders;
  forgotHref: string;
  callback?: string;
  onSuccess: () => void;
  onChallenge: () => void;
}) {
  const { t } = useLocale();
  const { pending, error, submit } = useAuthAction();
  const captcha = useCaptcha(providers.turnstileSiteKey);
  const hasPasskey = typeof PublicKeyCredential !== "undefined";
  const hasAlternatives = hasPasskey || providers.github;

  function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void submit(async () => {
      const result = await authRequest(
        "sign-in/email",
        { email: String(form.get("email") ?? "").trim(), password: form.get("password") },
        captcha.headers,
      ).finally(captcha.reset);
      if (result.twoFactorRedirect) onChallenge();
      else onSuccess();
    });
  }

  return (
    <>
      <form method="post" onSubmit={signIn} aria-busy={pending} className="grid gap-4">
        <AuthEmailField />
        <PasswordField
          label={t(m.publicPassword)}
          labelAction={
            providers.passwordReset ? (
              <a href={forgotHref} className={`text-xs ${authLink}`}>
                {t(m.authForgot)}
              </a>
            ) : undefined
          }
          name="password"
          autoComplete="current-password"
          required
        />
        {captcha.widget}
        <AuthError error={error} />
        <Button
          type="submit"
          variant="primary"
          className="w-full"
          disabled={pending || captcha.required}
        >
          {t(m.publicEmailSignIn)}
        </Button>
      </form>
      {hasAlternatives && (
        <div className="grid gap-2.5">
          <AuthDivider />
          {hasPasskey && (
            <PasskeyAuthButton
              pending={pending}
              onClick={() =>
                void submit(async () => {
                  await signInWithPasskey();
                  onSuccess();
                })
              }
            />
          )}
          {providers.github && (
            <GitHubAuth
              divider={false}
              pending={pending}
              onClick={() => void submit(() => signInWithGitHub(callback))}
            />
          )}
        </div>
      )}
      {providers.devLogin && (
        <form
          className="grid gap-2.5 border-t border-dashed border-border pt-4"
          method="post"
          aria-busy={pending}
          onSubmit={(event) => {
            event.preventDefault();
            const username = new FormData(event.currentTarget).get("username");
            void submit(async () => {
              await authRequest("dev-login", { username });
              onSuccess();
            });
          }}
        >
          <label className="grid gap-1.5 text-sm font-medium text-foreground">
            <span>{t(m.publicDevUsername)}</span>
            <Input
              name="username"
              autoComplete="username"
              className="text-base outline-none sm:text-sm"
              required
              maxLength={32}
            />
          </label>
          <Button type="submit" className="w-full" disabled={pending}>
            {t(m.publicDevLogin)}
          </Button>
        </form>
      )}
    </>
  );
}
