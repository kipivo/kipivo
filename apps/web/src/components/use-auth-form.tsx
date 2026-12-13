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
import { type AuthMode } from "@kipivo/ui/web";
import { useNavigate } from "@tanstack/react-router";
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

export function useAuthForm({ mode, nativeSurface, apiBaseUrl = "" }: AuthFormProps) {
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

  return {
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
    consent:
      existingSession && nativeSurface
        ? {
            t,
            surface,
            existingSession,
            approving,
            handleOneClickApprove,
            handleSwitchAccount,
            feedback,
          }
        : null,
    credentials: {
      busy,
      handleProviderSelect,
      activeProvider,
      t,
      handleSubmit,
      method,
      passwordId,
      showPassword,
      setShowPassword,
      feedback,
      submitting,
      submit,
    },
    verification: {
      handleVerifyMagicLink,
      tokenId,
      t,
      preview,
      magicPendingEmail,
      magicTokenInput,
      setMagicTokenInput,
      feedback,
      busy,
      submitting,
      changeMethod,
    },
  };
}
export type AuthFormState = ReturnType<typeof useAuthForm>;
