import { useTranslations } from "@kipivo/i18n/web";
import { authErrorKey, type AuthErrorKey } from "@kipivo/i18n";
import {
  EmailSignInInputSchema,
  EmailSignUpInputSchema,
  MagicLinkRequestInputSchema,
  MagicLinkVerifyInputSchema,
  type OAuthProvider,
  type AuthSession,
} from "@kipivo/auth";
import { createAuthClient } from "@kipivo/auth/client";
import { type AuthMode, Badge, Button, Input } from "@kipivo/ui/web";
import { Link, useNavigate } from "@tanstack/react-router";
import { type FormEvent, useEffect, useId, useMemo, useState } from "react";

export interface AuthFormProps {
  mode: "sign-in" | "sign-up";
  nativeSurface?: "desktop" | "mobile" | "cli";
  apiBaseUrl?: string;
}

function notifyAuthChanged() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event("kipivo:auth-changed"));
  }
}

export function AuthForm({ mode, nativeSurface, apiBaseUrl = "" }: AuthFormProps) {
  const t = useTranslations();
  const navigate = useNavigate();
  const [method, setMethod] = useState<AuthMode>(mode === "sign-up" ? "signup" : "signin");
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const surface = nativeSurface ? t(`auth.${nativeSurface}`) : "";
  const passwordId = useId();
  const tokenId = useId();
  const [activeProvider, setActiveProvider] = useState<OAuthProvider | null>(null);
  const busy = submitting || activeProvider !== null;
  const [error, setError] = useState<AuthErrorKey | "auth.approvalFailed" | null>(null);
  const [redirecting, setRedirecting] = useState(false);
  const [existingSession, setExistingSession] = useState<AuthSession | null>(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [approving, setApproving] = useState(false);

  const [magicPendingEmail, setMagicPendingEmail] = useState<string | null>(null);
  const [magicTokenInput, setMagicTokenInput] = useState("");
  const [preview, setPreview] = useState(false);
  const methods = {
    signin: {
      label: t("common.signIn"),
      heading: t("auth.welcome"),
      subtitle: t("auth.signInText"),
      submit: t("common.signIn"),
      schema: EmailSignInInputSchema,
    },
    signup: {
      label: t("auth.signup"),
      heading: t("common.signUp"),
      subtitle: t("auth.signUpText"),
      submit: t("common.signUp"),
      schema: EmailSignUpInputSchema,
    },
    magic: {
      label: t("auth.magic"),
      heading: t("auth.passwordless"),
      subtitle: t("auth.magicText"),
      submit: t("auth.send"),
      schema: MagicLinkRequestInputSchema,
    },
  };
  const { heading, subtitle, submit, schema } = methods[method];
  const feedback = error ? (
    <p role="alert" className="text-xs text-destructive">
      {t(error)}
    </p>
  ) : redirecting ? (
    <p role="status">{t("auth.authorized", { surface })}</p>
  ) : magicPendingEmail ? (
    <p role="status">{preview ? t("auth.issued") : t("auth.sent")}</p>
  ) : null;

  const authClient = useMemo(() => createAuthClient({ apiBaseUrl }), [apiBaseUrl]);

  useEffect(() => {
    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      const tokenFromUrl = params.get("magic_token");
      if (tokenFromUrl) {
        setMethod("magic");
        setMagicPendingEmail("");
        setMagicTokenInput(tokenFromUrl);
      }
    }

    let cancelled = false;
    void authClient
      .getSession()
      .then((session) => {
        if (!cancelled) setExistingSession(session);
      })
      .catch(() => {
        if (!cancelled) setExistingSession(null);
      })
      .finally(() => {
        if (!cancelled) setCheckingSession(false);
      });
    return () => {
      cancelled = true;
    };
  }, [authClient]);

  async function finishSignIn() {
    notifyAuthChanged();
    if (!nativeSurface) {
      await navigate({ to: "/devices" });
      return;
    }
    const params = new URLSearchParams(window.location.search);
    const codeChallenge = params.get("code_challenge");
    const state = params.get("state");
    const redirectUri = params.get("redirect_uri");
    if (!codeChallenge || !state || !redirectUri) {
      setError("auth.approvalFailed");
      return;
    }

    const res = await fetch(`${apiBaseUrl}/api/auth/native/issue`, {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ surface: nativeSurface, codeChallenge, redirectUri }),
    });
    if (!res.ok) {
      setError("auth.approvalFailed");
      return;
    }
    const data = (await res.json()) as { code: string };
    const target = new URL(redirectUri);
    target.searchParams.set("code", data.code);
    target.searchParams.set("state", state);
    setRedirecting(true);
    window.location.href = target.toString();
  }

  async function handleOneClickApprove() {
    setApproving(true);
    setError(null);
    try {
      await finishSignIn();
    } catch {
      setError("auth.approvalFailed");
    } finally {
      setApproving(false);
    }
  }

  async function handleSwitchAccount() {
    try {
      await authClient.signOut();
      notifyAuthChanged();
      setExistingSession(null);
      setError(null);
    } catch (err) {
      setError(authErrorKey(err));
    }
  }

  function changeMethod(next: AuthMode) {
    setMethod(next);
    setError(null);
    setMagicPendingEmail(null);
    setMagicTokenInput("");
    setPreview(false);
    setShowPassword(false);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const input = {
      email: String(data.get("email") ?? "").trim(),
      name: String(data.get("name") ?? "").trim(),
      password: String(data.get("password") ?? ""),
    };
    const result = schema.safeParse(method === "magic" ? { email: input.email } : input);
    if (!result.success) {
      const field = result.error.issues[0]?.path[0];
      if (typeof field === "string")
        form.querySelector<HTMLInputElement>(`input[name="${field}"]`)?.focus();
      setError(
        field === "email"
          ? "common.authErrors.invalidEmail"
          : field === "name"
            ? "common.authErrors.invalidName"
            : method === "signup"
              ? "common.authErrors.passwordLength"
              : "common.authErrors.passwordRequired",
      );
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      if (method === "magic") {
        const result = await authClient.requestMagicLink({ email: input.email });
        setMagicPendingEmail(input.email);
        setPreview(Boolean(result.devToken));
        setMagicTokenInput(result.devToken ?? "");
        return;
      }
      if (method === "signup") await authClient.signUpWithEmail(input);
      else await authClient.signInWithEmail({ email: input.email, password: input.password });
      await finishSignIn();
    } catch (err) {
      setError(authErrorKey(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleVerifyMagicLink() {
    if (busy) return;
    const input = MagicLinkVerifyInputSchema.safeParse({ token: magicTokenInput.trim() });
    if (!input.success) {
      setError("common.authErrors.invalidLink");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await authClient.verifyMagicLink(input.data);
      await finishSignIn();
    } catch (err) {
      setError(authErrorKey(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleProviderSelect(provider: OAuthProvider) {
    if (busy) return;
    setError(null);
    setActiveProvider(provider);
    const params = new URLSearchParams({
      format: "json",
      redirect_to: nativeSurface
        ? window.location.href
        : new URL("/devices", window.location.origin).href,
    });
    try {
      const response = await fetch(`${apiBaseUrl}/api/auth/oauth/${provider}/start?${params}`, {
        credentials: "include",
      });
      const result: { authorizationUrl?: string } = await response.json();
      if (!response.ok || typeof result.authorizationUrl !== "string") {
        setError("common.authErrors.provider");
        return;
      }
      window.location.assign(result.authorizationUrl);
    } catch {
      setError("common.authErrors.provider");
    } finally {
      setActiveProvider(null);
    }
  }

  if (!checkingSession && existingSession && nativeSurface) {
    return (
      <div className="mx-auto flex max-w-xl flex-col gap-5 rounded-xl border border-border bg-card p-6 shadow-sm">
        <div className="flex items-center justify-between">
          <Badge tone="success" dot>
            {t("auth.signedIn")}
          </Badge>
          <span className="text-xs text-muted-foreground">{t("auth.consent")}</span>
        </div>
        <div className="space-y-1.5">
          <h1 className="text-xl font-semibold text-foreground">
            {t("auth.authorize", { surface })}
          </h1>
          <p className="text-sm text-muted-foreground">
            {t.rich(
              "auth.signedInAs",
              { strong: (children) => <strong className="text-foreground">{children}</strong> },
              { email: existingSession.user.email, surface },
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button
            variant="primary"
            disabled={approving}
            onClick={() => void handleOneClickApprove()}
          >
            {approving
              ? t("consent.authorizing")
              : t("auth.continue", { email: existingSession.user.email, surface })}
          </Button>
          <Button variant="ghost" onClick={() => void handleSwitchAccount()}>
            {t("auth.switch")}
          </Button>
        </div>
        {feedback}
      </div>
    );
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
          <>
            <div className="mt-5 grid grid-cols-2 gap-2">
              {(["github", "google"] as const).map((provider) => (
                <Button
                  key={provider}
                  icon={<ProviderGlyph id={provider} />}
                  className="h-9"
                  variant="secondary"
                  disabled={busy}
                  onClick={() => void handleProviderSelect(provider)}
                >
                  {activeProvider === provider
                    ? t("auth.connecting")
                    : provider === "github"
                      ? "GitHub"
                      : "Google"}
                </Button>
              ))}
            </div>
            <div className="my-4 flex items-center gap-3 text-[11px] text-muted-foreground">
              <span className="h-px flex-1 bg-border" />
              {t("auth.or")}
              <span className="h-px flex-1 bg-border" />
            </div>
            <form
              method="post"
              noValidate
              className="space-y-3 text-xs font-medium"
              onSubmit={(event) => void handleSubmit(event)}
            >
              {method === "signup" && (
                <label className="grid gap-1.5">
                  {t("common.fullName")}
                  <Input name="name" autoComplete="name" maxLength={80} required />
                </label>
              )}
              <label className="grid gap-1.5">
                {t("common.email")}
                <Input
                  name="email"
                  type="email"
                  autoComplete="email"
                  placeholder="you@company.com"
                  required
                />
              </label>
              {method !== "magic" && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label htmlFor={passwordId}>{t("common.password")}</label>
                    {method === "signin" && (
                      <Link
                        to="/forgot-password"
                        className="text-[11px] text-muted-foreground hover:text-foreground"
                      >
                        {t("auth.forgot")}
                      </Link>
                    )}
                  </div>
                  <div className="relative">
                    <Input
                      id={passwordId}
                      name="password"
                      className="pr-28"
                      type={showPassword ? "text" : "password"}
                      autoComplete={method === "signup" ? "new-password" : "current-password"}
                      maxLength={128}
                      required
                      placeholder={method === "signup" ? t("auth.passwordHint") : undefined}
                    />
                    <button
                      type="button"
                      className="absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer rounded px-1.5 py-1 text-[11px] text-muted-foreground hover:text-foreground"
                      onClick={() => setShowPassword(!showPassword)}
                    >
                      {showPassword ? t("auth.hide") : t("auth.show")}
                    </button>
                  </div>
                </div>
              )}
              {feedback}
              <Button type="submit" disabled={busy} className="mt-1 h-9 w-full">
                {submitting ? t("auth.busy") : submit}
              </Button>
            </form>
          </>
        ) : (
          <form
            method="post"
            className="mt-5 space-y-3 rounded-lg border border-border bg-muted/35 p-4 text-xs"
            onSubmit={(event) => {
              event.preventDefault();
              void handleVerifyMagicLink();
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor={tokenId} className="font-semibold">
                {t("auth.verify")}
              </label>
              {preview && <Badge tone="warning">{t("auth.preview")}</Badge>}
            </div>
            <p className="break-words leading-5 text-muted-foreground">
              {t.rich(
                "auth.verifyText",
                { strong: (children) => <strong>{children}</strong> },
                { email: magicPendingEmail || t("auth.emailLink") },
              )}
            </p>
            <Input
              id={tokenId}
              autoComplete="one-time-code"
              value={magicTokenInput}
              required
              onChange={(event) => setMagicTokenInput(event.target.value)}
              placeholder={t("auth.placeholder")}
            />
            {feedback}
            <Button type="submit" className="w-full" disabled={busy}>
              {submitting ? t("auth.busy") : t("auth.submit")}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="w-full"
              disabled={busy}
              onClick={() => changeMethod("magic")}
            >
              {t("auth.resend")}
            </Button>
          </form>
        )}
        <p className="mt-4 text-center text-[11px] leading-4 text-muted-foreground">
          {t("auth.privacy")}
        </p>
      </section>
    </div>
  );
}

// Adapted from the @voidmix/ui AuthCard provider icons for the two supported providers.
function ProviderGlyph({ id }: { id: OAuthProvider }) {
  if (id === "google") {
    return (
      <svg viewBox="0 0 18 18" width="15" height="15" aria-hidden="true" className="shrink-0">
        <path
          fill="currentColor"
          d="M9 7.36v3.48h4.84c-.21 1.12-.85 2.07-1.8 2.7v2.24h2.91c1.7-1.57 2.68-3.88 2.68-6.62 0-.64-.06-1.26-.17-1.8H9Z"
        />
        <path
          fill="currentColor"
          fillOpacity="0.72"
          d="M9 17.8c2.43 0 4.47-.8 5.96-2.18l-2.91-2.24c-.8.54-1.83.86-3.05.86-2.34 0-4.33-1.58-5.04-3.71H.95v2.31A9 9 0 0 0 9 17.8Z"
        />
        <path
          fill="currentColor"
          fillOpacity="0.52"
          d="M3.96 10.53a5.4 5.4 0 0 1 0-3.46V4.76H.95a9 9 0 0 0 0 8.08l3.01-2.31Z"
        />
        <path
          fill="currentColor"
          fillOpacity="0.86"
          d="M9 3.36c1.32 0 2.51.45 3.44 1.34l2.58-2.58C13.46.67 11.43-.2 9-.2A9 9 0 0 0 .95 4.76l3.01 2.31C4.67 4.94 6.66 3.36 9 3.36Z"
        />
      </svg>
    );
  }
  if (id === "github") {
    return (
      <svg viewBox="0 0 18 18" width="15" height="15" aria-hidden="true" className="shrink-0">
        <path
          fill="currentColor"
          fillRule="evenodd"
          clipRule="evenodd"
          d="M9 .75a8.25 8.25 0 0 0-2.61 16.08c.41.07.56-.18.56-.4v-1.4c-2.29.5-2.77-1.1-2.77-1.1-.38-.95-.91-1.2-.91-1.2-.75-.51.06-.5.06-.5.83.06 1.26.85 1.26.85.74 1.26 1.93.9 2.4.69.08-.53.29-.9.52-1.1-1.83-.21-3.75-.92-3.75-4.08 0-.9.32-1.64.85-2.22-.08-.21-.37-1.05.08-2.19 0 0 .7-.22 2.27.85a7.9 7.9 0 0 1 4.14 0c1.58-1.07 2.27-.85 2.27-.85.45 1.14.17 1.98.08 2.19.53.58.85 1.32.85 2.22 0 3.17-1.92 3.87-3.76 4.07.3.26.56.76.56 1.54v2.28c0 .22.15.48.57.4A8.25 8.25 0 0 0 9 .75Z"
        />
      </svg>
    );
  }
}
