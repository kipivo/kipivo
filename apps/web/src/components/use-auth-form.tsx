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

function useSignInActions(
  account: ReturnType<typeof useAccount>,
  flow: ReturnType<typeof createAuthFlowStore>,
  nativeSurface: AuthFormProps["nativeSurface"],
  apiBaseUrl: string,
  busy: boolean,
) {
  const { setError } = flow;
  const authClient = account.client;
  const navigate = useNavigate();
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
    try {
      await authClient.signOut();
      account.clear();
      notifyAuthChanged();
      setError(null);
    } catch (err) {
      setError(authErrorKey(err));
    }
  }

  async function handleProviderSelect(provider: OAuthProvider) {
    if (busy) return;
    flow.provider(provider);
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
      flow.finish();
    }
  }

  return { finishSignIn, handleOneClickApprove, handleSwitchAccount, handleProviderSelect };
}
function readCredentials(
  form: HTMLFormElement,
  method: AuthMethod,
  setError: ReturnType<typeof createAuthFlowStore>["setError"],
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
  const surface = nativeSurface ? t(`auth.${nativeSurface}`) : "";
  const passwordId = useId();
  const tokenId = useId();
  const busy = submitting || activeProvider !== null;
  const account = useAccount(apiBaseUrl);
  const authClient = account.client;
  const existingSession = useStore(account.store, (s) => s.session);
  const checkingSession = useStore(account.store, (s) => s.checking);

  const [magicTokenInput, setMagicTokenInput] = useState("");
  const methods = useAuthMethods();
  const { finishSignIn, handleOneClickApprove, handleSwitchAccount, handleProviderSelect } =
    useSignInActions(account, flow, nativeSurface, apiBaseUrl, busy);
  const { heading, subtitle, submit } = methods[method];
  const feedback = error ? (
    <p role="alert" className="text-xs text-destructive">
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
      }
    }

    void account.refresh();
  }, [account, flow]);

  function changeMethod(next: AuthMethod) {
    flow.changeMethod(next);
    setMagicTokenInput("");
    setShowPassword(false);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const input = readCredentials(event.currentTarget, method, setError);
    if (!input) return;
    flow.submit();
    try {
      if (method === "magic") {
        const result = await authClient.requestMagicLink({ email: input.email });
        flow.verifyMagic(input.email, Boolean(result.devToken));
        setMagicTokenInput(result.devToken ?? "");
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
