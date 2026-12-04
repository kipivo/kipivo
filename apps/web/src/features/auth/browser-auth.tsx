import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { Navigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { AuthFooterBand, AuthHeading, authLink } from "../../layouts/auth-layout";
import { useBrowserSession } from "./auth";
import { AuthLoadingSkeleton, AuthUnavailable } from "./auth-form";
import { afterSignIn, authHref, type AuthContinuation } from "./auth-navigation";
import { useAuthProviders } from "./auth-providers";
import { useFactorChallenge } from "./factor-challenge";
import { SignInForm } from "./sign-in-form";
import { SignUpForm } from "./sign-up-form";

export function SignedInRedirect({ search }: { search: AuthContinuation }) {
  const destination = afterSignIn(search);
  useEffect(() => {
    if (destination !== "/console") window.location.replace(destination);
  }, [destination]);
  return destination === "/console" ? <Navigate to="/console" replace /> : null;
}

export function BrowserAuth({
  mode = "sign-in",
  heading,
  search,
}: {
  mode?: "sign-in" | "sign-up";
  heading?: string;
  search: AuthContinuation;
}) {
  const { t } = useLocale();
  const session = useBrowserSession();
  const register = mode === "sign-up";
  const providers = useAuthProviders();
  const challenge = useFactorChallenge(!register && session === "signed-out");
  const factorHref = authHref("/two-factor", search);
  const signIn = authHref("/sign-in", search);

  useEffect(() => {
    if (challenge === true && session === "signed-out") window.location.replace(factorHref);
  }, [challenge, factorHref, session]);
  const onSuccess = () => window.location.assign(afterSignIn(search));
  const title = heading ?? t(register ? m.publicCreateAccount : m.publicConsole);
  const waiting = session === "loading" || (!register && challenge !== false);

  return (
    <>
      <AuthHeading>{title}</AuthHeading>
      {session === "error" || providers === "error" || challenge === "error" ? (
        <AuthUnavailable />
      ) : !providers || waiting ? (
        <AuthLoadingSkeleton />
      ) : register ? (
        <>
          <SignUpForm providers={providers} callback={signIn} onSuccess={onSuccess} />
          <AuthFooterBand>
            <a href={signIn} className={authLink}>
              {t(m.publicUseExistingAccount)}
            </a>
          </AuthFooterBand>
        </>
      ) : (
        <>
          <SignInForm
            providers={providers}
            callback={signIn}
            forgotHref={authHref("/forgot-password", search)}
            onSuccess={onSuccess}
            onChallenge={() => window.location.replace(factorHref)}
          />
          {providers.allowSignup && (
            <AuthFooterBand>
              <a href={authHref("/sign-up", search)} className={authLink}>
                {t(m.publicCreateAccount)}
              </a>
            </AuthFooterBand>
          )}
        </>
      )}
    </>
  );
}
