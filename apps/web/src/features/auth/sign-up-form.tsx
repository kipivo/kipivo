import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { Button, Input } from "@kipivo/ui";
import { authRequest } from "./auth";
import {
  AuthEmailField,
  AuthError,
  GitHubAuth,
  NewPasswordFields,
  signInWithGitHub,
  useAuthAction,
  useCaptcha,
} from "./auth-form";
import type { AuthProviders } from "./auth-providers";

export function SignUpForm({
  providers,
  callback,
  onSuccess,
}: {
  providers: AuthProviders;
  callback?: string;
  onSuccess: () => void;
}) {
  const locale = useLocale();
  const options = { locale };
  const { pending, error, submit } = useAuthAction(m.authSignupFailed);
  const captcha = useCaptcha(providers.turnstileSiteKey);
  return (
    <>
      {providers.allowSignup ? (
        <form
          className="grid gap-3.5"
          method="post"
          aria-busy={pending}
          onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            const email = String(form.get("email") ?? "").trim();
            const name = String(form.get("name") ?? "").trim() || email.split("@")[0];
            const password = form.get("password");
            if (password !== form.get("confirmation")) return;
            void submit(async () => {
              await authRequest(
                "sign-up/email",
                { email, name, password },
                captcha.headers,
              ).finally(captcha.reset);
              onSuccess();
            });
          }}
        >
          <label className="grid gap-1.5 text-sm font-medium">
            {m.authDisplayName({}, options)}
            <Input name="name" autoComplete="name" className="text-base" maxLength={128} />
          </label>
          <AuthEmailField />
          <NewPasswordFields label={m.publicPassword({}, options)} />
          {captcha.widget}
          <Button type="submit" variant="primary" disabled={pending || captcha.required}>
            {m.publicCreateAccount({}, options)}
          </Button>
        </form>
      ) : (
        <p className="text-sm text-muted-foreground">{m.publicSignupDisabled({}, options)}</p>
      )}
      {providers.github && (
        <GitHubAuth
          divider={providers.allowSignup}
          pending={pending}
          onClick={() => void submit(() => signInWithGitHub(callback))}
        />
      )}
      <AuthError error={error} />
    </>
  );
}
