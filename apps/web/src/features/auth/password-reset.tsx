import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { Button, Notice } from "@kipivo/ui";
import { useState, useSyncExternalStore } from "react";
import { AuthHeading, authLink } from "../../layouts/auth-layout";
import { authRequest } from "./auth";
import {
  AuthEmailField,
  AuthError,
  AuthUnavailable,
  NewPasswordFields,
  useAuthAction,
} from "./auth-form";
import { authHref, type AuthContinuation } from "./auth-navigation";
import { useAuthProviders } from "./auth-providers";

const subscribe = () => () => {};
const clientReady = () => true;
const serverReady = () => false;

export function ForgotPassword({ search }: { search: AuthContinuation }) {
  const providers = useAuthProviders();
  const { t } = useLocale();
  const [sent, setSent] = useState(false);
  const { pending, error, submit } = useAuthAction(m.authResetRequestFailed);
  return (
    <>
      <AuthHeading>{t(m.authReset)}</AuthHeading>
      {providers === "error" ? (
        <AuthUnavailable />
      ) : !providers ? (
        <p className="text-sm text-muted-foreground" role="status">
          {t(m.publicCheckingSession)}
        </p>
      ) : !providers.passwordReset ? (
        <Notice>{t(m.authResetUnavailable)}</Notice>
      ) : sent ? (
        <p role="status" className="text-sm text-success">
          {t(m.authResetSent)}
        </p>
      ) : (
        <form
          method="post"
          className="grid gap-3.5"
          aria-busy={pending}
          onSubmit={(event) => {
            event.preventDefault();
            const email = String(new FormData(event.currentTarget).get("email") ?? "").trim();
            void submit(async () => {
              await authRequest("request-password-reset", { email });
              setSent(true);
            });
          }}
        >
          <AuthEmailField />
          <AuthError error={error} />
          <Button type="submit" variant="primary" disabled={pending}>
            {t(m.authSendReset)}
          </Button>
        </form>
      )}
      <BackToSignIn search={search} />
    </>
  );
}

export function ResetPassword({ token }: { token?: string }) {
  const { t } = useLocale();
  const ready = useSyncExternalStore(subscribe, clientReady, serverReady);
  const [complete, setComplete] = useState(false);
  const { pending, error, submit } = useAuthAction(m.authResetFailed);
  return (
    <>
      <AuthHeading>{t(m.authReset)}</AuthHeading>
      {complete ? (
        <p role="status" className="text-sm text-success">
          {t(m.authResetSuccess)}
        </p>
      ) : !token ? (
        <Notice>{t(m.authResetFailed)}</Notice>
      ) : (
        <form
          method="post"
          className="grid gap-3.5"
          aria-busy={pending}
          onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            const newPassword = form.get("password");
            if (newPassword !== form.get("confirmation")) return;
            void submit(async () => {
              await authRequest("reset-password", { token, newPassword });
              window.history.replaceState(window.history.state, "", "/reset-password");
              setComplete(true);
            });
          }}
        >
          <fieldset disabled={pending || !ready} className="grid gap-3.5">
            <NewPasswordFields label={t(m.authNewPassword)} />
            <AuthError error={error} />
            <Button type="submit" variant="primary" disabled={pending || !ready}>
              {t(m.authReset)}
            </Button>
          </fieldset>
        </form>
      )}
      <BackToSignIn />
    </>
  );
}

function BackToSignIn({ search = {} }: { search?: AuthContinuation }) {
  const { t } = useLocale();
  return (
    <a href={authHref("/sign-in", search)} className={`w-fit text-sm ${authLink}`}>
      {t(m.authBackToSignIn)}
    </a>
  );
}
