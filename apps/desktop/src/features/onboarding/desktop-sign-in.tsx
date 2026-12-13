import { allowLocal, localApi, productionApi } from "../../lib/auth-endpoint";
import { useTranslations, LanguageSelect } from "@kipivo/i18n/desktop";
import { authErrorKey, type AuthErrorKey } from "@kipivo/i18n";
import { createAuthClient, startNativeBrowserAuth } from "@kipivo/auth/client";
import { Button, Dialog } from "@kipivo/ui/web";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useMemo, useRef, useState } from "react";

import type { DesktopOnboardingGateProps } from "./onboarding-gate";

interface LoopbackStartResult {
  callbackId: string;
  redirectUri: string;
}

interface LoopbackPollResult {
  status: string;
  callbackUrl: string | null;
}

const CLOUD_ENVIRONMENTS = {
  production: {
    webOrigin: "https://kipivo.com",
    apiBaseUrl: productionApi,
  },
  local: {
    webOrigin: "http://127.0.0.1:3000",
    apiBaseUrl: import.meta.env.DEV ? "" : localApi,
  },
} as const;

export function DesktopSignIn(props: DesktopOnboardingGateProps) {
  const t = useTranslations();
  const [open, setOpen] = useState(true);
  return (
    <main className="grid w-full min-h-dvh place-items-center bg-muted/40 text-foreground">
      {open ? (
        <SignInDialog
          isTauri={props.isTauri}
          onAuthenticated={props.onAuthenticated}
          close={() => setOpen(false)}
        />
      ) : (
        <div className="flex flex-col items-center gap-5">
          <h1 className="text-3xl font-semibold tracking-tight">Kipivo</h1>
          <Button className="min-w-40" aria-haspopup="dialog" onClick={() => setOpen(true)}>
            {t("common.signIn")}
          </Button>
          <LanguageSelect />
        </div>
      )}
    </main>
  );
}

function SignInDialog({
  isTauri,
  onAuthenticated,
  close,
}: Pick<DesktopOnboardingGateProps, "isTauri" | "onAuthenticated"> & { close: () => void }) {
  const t = useTranslations();
  const [cloudEnv, setCloudEnv] = useState<"production" | "local">(
    import.meta.env.VITE_KIPIVO_LOCAL === "1" ? "local" : "production",
  );
  const activeCloud = CLOUD_ENVIRONMENTS[cloudEnv];
  const authClient = useMemo(
    () => createAuthClient({ apiBaseUrl: activeCloud.apiBaseUrl }),
    [activeCloud.apiBaseUrl],
  );

  // --- Auth Gate state ---
  const [authMode, setAuthMode] = useState<"sign-in" | "sign-up">("sign-in");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState<"browser" | "email" | "saving" | null>(null);
  const authBusy = busy !== null;
  const active = useRef(true);
  const emailInput = useRef<HTMLInputElement>(null);
  const [authStatus, setAuthStatus] = useState<"setup.opened" | "setup.tabOpened" | null>(null);
  const [authError, setAuthError] = useState<
    AuthErrorKey | "setup.exchange" | "setup.timeout" | "setup.launchFailed" | null
  >(null);
  const [pendingBrowserUrl, setPendingBrowserUrl] = useState<string | null>(null);
  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const callback = useRef<string | null>(null);
  function stopPolling() {
    if (pollTimer.current) clearTimeout(pollTimer.current);
    const callbackId = callback.current;
    callback.current = null;
    if (callbackId) void invoke("kipivo_cancel_oauth_loopback", { callbackId }).catch(() => {});
  }

  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      stopPolling();
    };
  }, []);

  function reset() {
    setAuthError(null);
    setAuthStatus(null);
    setPendingBrowserUrl(null);
  }

  async function handleBrowserPkceSignIn() {
    reset();
    setBusy("browser");
    try {
      const loopback = isTauri
        ? await invoke<LoopbackStartResult>("kipivo_begin_oauth_loopback")
        : null;
      callback.current = loopback?.callbackId ?? null;
      if (!active.current) return stopPolling();
      const pending = await startNativeBrowserAuth({
        webOrigin: activeCloud.webOrigin,
        surface: "desktop",
        redirectUri: loopback?.redirectUri,
      });
      if (!active.current) return;
      setPendingBrowserUrl(pending.authorizeUrl);
      if (!loopback) {
        window.open(pending.authorizeUrl, "_blank", "noopener,noreferrer");
        setAuthStatus("setup.tabOpened");
        setBusy(null);
        return;
      }

      await invoke("kipivo_open_external_url", { url: pending.authorizeUrl });
      if (!active.current) return;
      setAuthStatus("setup.opened");
      // Only one poll can be in flight. Closing the dialog invalidates this attempt.
      const poll = async () => {
        try {
          const polled = await invoke<LoopbackPollResult>("kipivo_poll_oauth_callback", {
            callbackId: loopback.callbackId,
          });
          if (!active.current) return;
          if (polled.status === "timeout" || polled.status === "unknown") {
            callback.current = null;
            reset();
            setAuthError("setup.timeout");
            setBusy(null);
            return;
          }
          if (polled.status !== "received" || !polled.callbackUrl) {
            pollTimer.current = setTimeout(poll, 500);
            return;
          }
          callback.current = null;
          reset();
          const parsed = pending.completeCallback(polled.callbackUrl);
          if (!parsed.ok) throw new Error("Invalid callback");
          setBusy("saving");
          const exchanged = await authClient.exchangeNativeAuthCode({
            code: parsed.code,
            codeVerifier: parsed.codeVerifier,
            redirectUri: pending.redirectUri,
            surface: "desktop",
          });
          if (!active.current) return;
          await onAuthenticated({
            apiBaseUrl: activeCloud.apiBaseUrl,
            user: exchanged.user,
            accessToken: exchanged.accessToken,
            expiresAt: exchanged.expiresAt,
          });
        } catch {
          stopPolling();
          reset();
          setAuthError("setup.exchange");
          setBusy(null);
        }
      };
      pollTimer.current = setTimeout(poll, 500);
    } catch {
      stopPolling();
      reset();
      setAuthError("setup.launchFailed");
      setBusy(null);
    }
  }

  async function handleEmailSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (authBusy) return;
    reset();
    setBusy("email");
    try {
      const session =
        authMode === "sign-up"
          ? await authClient.signUpWithEmail({
              email: email.trim(),
              password,
              name: name.trim() || email.trim().split("@")[0] || "Kipivo User",
            })
          : await authClient.signInWithEmail({
              email: email.trim(),
              password,
            });
      if (!active.current) return;
      await onAuthenticated({
        apiBaseUrl: activeCloud.apiBaseUrl,
        user: session.user,
        expiresAt: session.expiresAt,
      });
    } catch (err) {
      setAuthError(authErrorKey(err));
    } finally {
      setBusy(null);
    }
  }

  const register = authMode === "sign-up";
  const canDismiss = !authBusy || busy === "browser";
  return (
    <Dialog
      open
      data-entry=""
      title={register ? t("setup.register") : t("setup.login")}
      closeLabel={t("desktop.close")}
      closeButton={canDismiss}
      closeOnBackdrop={false}
      initialFocus={emailInput}
      onOpenChange={(next) => {
        if (!next && canDismiss) {
          active.current = false;
          stopPolling();
          close();
        }
      }}
      width="26rem"
      className="max-h-[94dvh]"
    >
      <div className="flex flex-col gap-4">
        {allowLocal && (
          <label className="flex items-center justify-between gap-3 text-xs">
            {t("setup.endpoint")}
            <select
              className="rounded-md border border-border bg-background px-2 py-1"
              disabled={authBusy}
              value={cloudEnv}
              onChange={(e) => {
                reset();
                setPassword("");
                setCloudEnv(e.target.value === "local" ? "local" : "production");
              }}
            >
              <option value="production">{t("setup.production")}</option>
              <option value="local">{t("setup.development")}</option>
            </select>
          </label>
        )}
        <form onSubmit={handleEmailSubmit}>
          <fieldset disabled={authBusy} className="flex min-w-0 flex-col gap-3">
            {authMode === "sign-up" && (
              <label className="flex flex-col gap-1 text-xs">
                <span className="font-medium text-foreground">{t("common.fullName")}</span>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  autoComplete="name"
                  maxLength={80}
                  required
                  className="rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground focus:border-ring focus:outline-hidden placeholder:text-muted-foreground"
                />
              </label>
            )}
            <label className="flex flex-col gap-1 text-xs">
              <span className="font-medium text-foreground">{t("common.email")}</span>
              <input
                ref={emailInput}
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@company.com"
                autoComplete="email"
                required
                className="rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground focus:border-ring focus:outline-hidden placeholder:text-muted-foreground"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs">
              <span className="font-medium text-foreground">{t("common.password")}</span>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={authMode === "sign-up" ? t("setup.minPassword") : t("setup.password")}
                autoComplete={authMode === "sign-up" ? "new-password" : "current-password"}
                maxLength={128}
                minLength={authMode === "sign-up" ? 10 : 1}
                required
                className="rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground focus:border-ring focus:outline-hidden placeholder:text-muted-foreground"
              />
            </label>

            {authError && (
              <p role="alert" className="text-xs text-destructive">
                {t(authError)}
              </p>
            )}
            <Button type="submit" className="mt-1 h-9" disabled={authBusy}>
              {busy === "email" || busy === "saving"
                ? t("desktop.working")
                : register
                  ? t("setup.create")
                  : t("setup.withEmail")}
            </Button>
          </fieldset>
        </form>
        {!register && (
          <>
            <div className="flex items-center gap-3 text-xs text-muted-foreground">
              <div className="h-px flex-1 bg-border" />
              {t("desktop.or")}
              <div className="h-px flex-1 bg-border" />
            </div>
            <Button
              variant="secondary"
              className="h-9"
              disabled={authBusy}
              onClick={handleBrowserPkceSignIn}
            >
              {busy === "browser" ? t("setup.waitingLogin") : t("desktop.browser")}
            </Button>
            {authStatus && (
              <p className="text-sm" role="status">
                {t(authStatus)}
              </p>
            )}
            {pendingBrowserUrl && (
              <details className="text-xs text-muted-foreground">
                <summary className="cursor-pointer">{t("setup.manualLink")}</summary>
                <p className="mt-2 select-all break-all">{pendingBrowserUrl}</p>
              </details>
            )}
          </>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
          <div className="flex items-center gap-1 text-xs text-muted-foreground">
            {register ? t("desktop.returning") : t("desktop.newUser")}
            <Button
              size="sm"
              variant="ghost"
              className="text-foreground"
              disabled={authBusy}
              onClick={() => {
                reset();
                setPassword("");
                setAuthMode(register ? "sign-in" : "sign-up");
              }}
            >
              {register ? t("common.signIn") : t("setup.signUp")}
            </Button>
          </div>
          <LanguageSelect />
        </div>
      </div>
    </Dialog>
  );
}
