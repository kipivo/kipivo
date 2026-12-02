import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { Button, Input } from "@kipivo/ui";
import type { FormEvent } from "react";
import { authLink } from "../../layouts/auth-layout";
import { authRequest } from "./auth";
import {
  AuthEmailField,
  AuthError,
  GitHubAuth,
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
  const locale = useLocale();
  const options = { locale };
  const { pending, error, submit } = useAuthAction();
  const captcha = useCaptcha(providers.turnstileSiteKey);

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
      <form method="post" onSubmit={signIn} aria-busy={pending} className="grid gap-3.5">
        <AuthEmailField />
        <PasswordField
          label={m.publicPassword({}, options)}
          name="password"
          autoComplete="current-password"
          required
        />
        {providers.passwordReset && (
          <a href={forgotHref} className={`w-fit justify-self-end text-sm ${authLink}`}>
            {m.authForgot({}, options)}
          </a>
        )}
        {captcha.widget}
        <Button type="submit" variant="primary" disabled={pending || captcha.required}>
          {m.publicEmailSignIn({}, options)}
        </Button>
      </form>
      {typeof PublicKeyCredential !== "undefined" && (
        <Button
          disabled={pending}
          onClick={() =>
            void submit(async () => {
              await signInWithPasskey();
              onSuccess();
            })
          }
        >
          {m.authPasskey({}, options)}
        </Button>
      )}
      {providers.github && (
        <GitHubAuth
          pending={pending}
          onClick={() => void submit(() => signInWithGitHub(callback))}
        />
      )}
      {providers.devLogin && (
        <form
          className="grid gap-2 border-t border-border pt-4"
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
          <label className="grid gap-1.5 text-sm font-medium">
            {m.publicDevUsername({}, options)}
            <Input
              name="username"
              autoComplete="username"
              className="text-base"
              required
              maxLength={32}
            />
          </label>
          <Button type="submit" disabled={pending}>
            {m.publicDevLogin({}, options)}
          </Button>
        </form>
      )}
      <AuthError error={error} />
    </>
  );
}
