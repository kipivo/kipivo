import { useTranslations } from "@kipivo/i18n/web";
import { createAuthFlowStore, type AuthMethod } from "../stores/auth-flow-store";
import { authErrorKey } from "@kipivo/i18n";
import {
  EmailSignInInputSchema,
  EmailSignUpInputSchema,
  MagicLinkRequestInputSchema,
  MagicLinkVerifyInputSchema,
  type OAuthProvider,
} from "@kipivo/auth";
import { useAccount } from "../stores/account-provider";
import { useStore } from "zustand";
import { useNavigate } from "@tanstack/react-router";
import { type FormEvent, useEffect, useId, useState } from "react";

export interface AuthFormProps {
  mode: "sign-in" | "sign-up";
  nativeSurface?: "desktop" | "mobile" | "cli";
  apiBaseUrl?: string;
}

export type AuthErrorField = "name" | "email" | "password" | null;

function useAuthMethods() {
  const t = useTranslations();
  return {
    signin: {
      label: t("common.signIn"),
      heading: t("auth.welcome"),
      subtitle: t("auth.signInText"),
      submit: t("common.signIn"),
    },
    signup: {
      label: t("auth.signup"),
      heading: t("common.signUp"),
      subtitle: t("auth.signUpText"),
      submit: t("common.signUp"),
    },
    magic: {
      label: t("auth.magic"),
      heading: t("auth.passwordless"),
      subtitle: t("auth.magicText"),
      submit: t("auth.send"),
    },
  };
}
function notifyAuthChanged() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event("kipivo:auth-changed"));
  }
}

function safeInternalRedirect(): string | null {
  if (typeof window === "undefined") return null;
  const raw = new URLSearchParams(window.location.search).get("redirect_to");
  if (!raw || !raw.startsWith("/") || raw.startsWith("//")) return null;
  return raw;
}

function hasNativePkceParams(): boolean {
  if (typeof window === "undefined") return true;
  const params = new URLSearchParams(window.location.search);
  return Boolean(params.get("code_challenge") && params.get("state") && params.get("redirect_uri"));
}

function useSignInActions(
  account: ReturnType<typeof useAccount>,
  flow: ReturnType<typeof createAuthFlowStore>,
  nativeSurface: AuthFormProps["nativeSurface"],
  apiBaseUrl: string,
  busy: boolean,
  setSwitching: (value: boolean) => void,
) {
  const { setError } = flow;
  const authClient = account.client;
  const navigate = useNavigate();
  async function finishSignIn() {
    notifyAuthChanged();
    if (!nativeSurface) {
      const next = safeInternalRedirect();
      if (next) {
        window.location.assign(next);
        return;
      }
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
    flow.redirect();
    window.location.href = target.toString();
  }

  async function handleOneClickApprove() {
    flow.approve();
    try {
      await finishSignIn();
    } catch {
      setError("auth.approvalFailed");
    } finally {
      flow.finish();
    }
  }

  async function handleSwitchAccount() {
    setSwitching(true);
    try {
      await authClient.signOut();
      account.clear();
      notifyAuthChanged();
      setError(null);
    } catch (err) {
      setError(authErrorKey(err));
    } finally {
      setSwitching(false);
    }
  }

  async function handleProviderSelect(provider: OAuthProvider) {
    if (busy) return;
    flow.provider(provider);
    const internalRedirect = safeInternalRedirect();
    const params = new URLSearchParams({
      format: "json",
      redirect_to: nativeSurface
        ? window.location.href
        : new URL(internalRedirect ?? "/devices", window.location.origin).href,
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
      flow.finish();
    }
  }

  return { finishSignIn, handleOneClickApprove, handleSwitchAccount, handleProviderSelect };
}
function readCredentials(
  form: HTMLFormElement,
  method: AuthMethod,
  setError: ReturnType<typeof createAuthFlowStore>["setError"],
  setErrorField: (field: AuthErrorField) => void,
) {
  const schema = {
    magic: MagicLinkRequestInputSchema,
    signin: EmailSignInInputSchema,
    signup: EmailSignUpInputSchema,
  }[method];
  const data = new FormData(form);
  const input = {
    email: String(data.get("email") ?? "").trim(),
    name: String(data.get("name") ?? "").trim(),
    password: String(data.get("password") ?? ""),
  };
  const result = schema.safeParse(method === "magic" ? { email: input.email } : input);
  if (!result.success) {
    const field = result.error.issues[0]?.path[0];
    if (field === "email" || field === "name" || field === "password") {
      setErrorField(field);
      form.querySelector<HTMLInputElement>(`input[name="${field}"]`)?.focus();
    } else {
      setErrorField(null);
    }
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
  setErrorField(null);
  return input;
}
export function useAuthForm({ mode, nativeSurface, apiBaseUrl = "" }: AuthFormProps) {
  const t = useTranslations();
  const [flow] = useState(() => createAuthFlowStore(mode === "sign-up" ? "signup" : "signin"));
  const {
    method,
    submitting,
    activeProvider,
    error,
    redirecting,
    approving,
    magicPendingEmail,
    preview,
  } = useStore(flow.store);
  const { setError } = flow;
  const [showPassword, setShowPassword] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [errorField, setErrorField] = useState<AuthErrorField>(null);
  const [resetSuccess, setResetSuccess] = useState(false);
  const [missingPkce, setMissingPkce] = useState(false);
  const [magicPrefilled, setMagicPrefilled] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);
  const surface = nativeSurface ? t(`auth.${nativeSurface}`) : "";
  const passwordId = useId();
  const passwordHintId = useId();
  const feedbackId = useId();
  const tokenId = useId();
  const busy = submitting || activeProvider !== null;
  const account = useAccount(apiBaseUrl);
  const authClient = account.client;
  const existingSession = useStore(account.store, (s) => s.session);
  const checkingSession = useStore(account.store, (s) => s.checking);

  const [magicTokenInput, setMagicTokenInput] = useState("");
  const methods = useAuthMethods();
  const { finishSignIn, handleOneClickApprove, handleSwitchAccount, handleProviderSelect } =
    useSignInActions(account, flow, nativeSurface, apiBaseUrl, busy, setSwitching);
  const { heading, subtitle, submit } = methods[method];
  const feedback = error ? (
    <p id={feedbackId} role="alert" className="text-xs text-destructive">
      {t(error)}
    </p>
  ) : redirecting ? (
    <p role="status">{t("auth.authorized", { surface })}</p>
  ) : magicPendingEmail ? (
    <p role="status">{preview ? t("auth.issued") : t("auth.sent")}</p>
  ) : null;

  useEffect(() => {
    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      const tokenFromUrl = params.get("magic_token");
      if (tokenFromUrl) {
        flow.verifyMagic("", false);
        setMagicTokenInput(tokenFromUrl);
        setMagicPrefilled(true);
      }
      if (params.get("reset") === "1") {
        setResetSuccess(true);
      }
      if (nativeSurface) {
        setMissingPkce(!hasNativePkceParams());
      }
    }

    void account.refresh();
  }, [account, flow, nativeSurface]);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = setTimeout(() => setResendCooldown((prev) => Math.max(0, prev - 1)), 1000);
    return () => clearTimeout(timer);
  }, [resendCooldown]);

  function changeMethod(next: AuthMethod) {
    flow.changeMethod(next);
    setErrorField(null);
    setMagicTokenInput("");
    setMagicPrefilled(false);
    setResendCooldown(0);
    setShowPassword(false);
  }

  function clearFieldError(field?: AuthErrorField) {
    if (!error) return;
    if (!field || errorField === field) {
      setError(null);
      setErrorField(null);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const input = readCredentials(event.currentTarget, method, setError, setErrorField);
    if (!input) return;
    flow.submit();
    try {
      if (method === "magic") {
        const result = await authClient.requestMagicLink({ email: input.email });
        flow.verifyMagic(input.email, Boolean(result.devToken));
        setMagicTokenInput(result.devToken ?? "");
        setMagicPrefilled(Boolean(result.devToken));
        setResendCooldown(60);
        return;
      }
      if (method === "signup") await authClient.signUpWithEmail(input);
      else await authClient.signInWithEmail({ email: input.email, password: input.password });
      await finishSignIn();
    } catch (err) {
      setError(authErrorKey(err));
    } finally {
      flow.finish();
    }
  }

  async function handleResendMagicLink() {
    if (busy || resendCooldown > 0 || !magicPendingEmail) return;
    flow.submit();
    try {
      const result = await authClient.requestMagicLink({ email: magicPendingEmail });
      flow.verifyMagic(magicPendingEmail, Boolean(result.devToken));
      if (result.devToken) {
        setMagicTokenInput(result.devToken);
        setMagicPrefilled(true);
      }
      setResendCooldown(60);
    } catch (err) {
      setError(authErrorKey(err));
    } finally {
      flow.finish();
    }
  }

  async function handleVerifyMagicLink() {
    if (busy) return;
    const input = MagicLinkVerifyInputSchema.safeParse({ token: magicTokenInput.trim() });
    if (!input.success) {
      setError("common.authErrors.invalidLink");
      return;
    }
    flow.submit();
    try {
      await authClient.verifyMagicLink(input.data);
      await finishSignIn();
    } catch (err) {
      setError(authErrorKey(err));
    } finally {
      flow.finish();
    }
  }

  return {
    checkingSession,
    existingSession,
    nativeSurface,
    missingPkce,
    resetSuccess,
    switching,
    handleSwitchAccount,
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
            switching,
            missingPkce,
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
      passwordHintId,
      feedbackId,
      errorField,
      clearFieldError,
      showPassword,
      setShowPassword,
      feedback,
      submitting,
      submit,
      missingPkce,
    },
    verification: {
      handleVerifyMagicLink,
      handleResendMagicLink,
      resendCooldown,
      magicPrefilled,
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
