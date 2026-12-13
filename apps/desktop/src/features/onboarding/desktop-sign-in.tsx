import { allowLocal, localApi, productionApi } from "../../lib/auth-endpoint";
import { useTranslations, LanguageSelect } from "@kipivo/i18n/desktop";
import { authErrorKey, type AuthErrorKey } from "@kipivo/i18n";
import { createAuthClient, startNativeBrowserAuth } from "@kipivo/auth/client";
import { Badge, Button, Panel } from "@kipivo/ui/web";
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
    label: "setup.production",
    webOrigin: "https://kipivo.com",
    apiBaseUrl: productionApi,
  },
  local: {
    label: "setup.development",
    webOrigin: "http://127.0.0.1:3000",
    apiBaseUrl: import.meta.env.DEV ? "" : localApi,
  },
} as const;

export function DesktopSignIn({
  isTauri,
  connected,
  health,
  onAuthenticated,
}: DesktopOnboardingGateProps) {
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
  const [authBusy, setAuthBusy] = useState(false);
  const [authStatus, setAuthStatus] = useState<"setup.opened" | "setup.tabOpened" | null>(null);
  const [authError, setAuthError] = useState<
    AuthErrorKey | "setup.exchange" | "setup.timeout" | "setup.launchFailed" | null
  >(null);
  const [pendingBrowserUrl, setPendingBrowserUrl] = useState<string | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    return () => {
      if (pollTimerRef.current) {
        clearInterval(pollTimerRef.current);
      }
    };
  }, []);

  async function handleBrowserPkceSignIn() {
    setAuthError(null);
    setAuthStatus(null);
    setAuthBusy(true);

    try {
      if (isTauri) {
        const loopback = await invoke<LoopbackStartResult>("kipivo_begin_oauth_loopback");
        const pending = await startNativeBrowserAuth({
          webOrigin: activeCloud.webOrigin,
          surface: "desktop",
          redirectUri: loopback.redirectUri,
        });
        setPendingBrowserUrl(pending.authorizeUrl);
        await invoke("kipivo_open_external_url", { url: pending.authorizeUrl });
        setAuthStatus("setup.opened");

        if (pollTimerRef.current) clearInterval(pollTimerRef.current);
        pollTimerRef.current = setInterval(() => {
          void (async () => {
            try {
              const polled = await invoke<LoopbackPollResult>("kipivo_poll_oauth_callback", {
                callbackId: loopback.callbackId,
              });
              if (polled.status === "received" && polled.callbackUrl) {
                if (pollTimerRef.current) clearInterval(pollTimerRef.current);
                const parsed = pending.completeCallback(polled.callbackUrl);
                if (!parsed.ok) {
                  setAuthError("setup.exchange");
                  setAuthBusy(false);
                  return;
                }
                const exchanged = await authClient.exchangeNativeAuthCode({
                  code: parsed.code,
                  codeVerifier: parsed.codeVerifier,
                  redirectUri: pending.redirectUri,
                  surface: "desktop",
                });
                setPendingBrowserUrl(null);
                setAuthBusy(false);
                await onAuthenticated({
                  apiBaseUrl: activeCloud.apiBaseUrl,
                  user: exchanged.user,
                  accessToken: exchanged.accessToken,
                  expiresAt: exchanged.expiresAt,
                });
              } else if (polled.status === "timeout" || polled.status === "unknown") {
                if (pollTimerRef.current) clearInterval(pollTimerRef.current);
                setAuthError("setup.timeout");
                setAuthBusy(false);
              }
            } catch {
              if (pollTimerRef.current) clearInterval(pollTimerRef.current);
              setAuthError("setup.exchange");
              setAuthBusy(false);
            }
          })();
        }, 500);
        return;
      }

      const pending = await startNativeBrowserAuth({
        webOrigin: activeCloud.webOrigin,
        surface: "desktop",
      });
      setPendingBrowserUrl(pending.authorizeUrl);
      window.open(pending.authorizeUrl, "_blank", "noopener,noreferrer");
      setAuthStatus("setup.tabOpened");
      setAuthBusy(false);
    } catch {
      setAuthError("setup.launchFailed");
      setAuthBusy(false);
    }
  }

  async function handleEmailSubmit(e: React.FormEvent) {
    e.preventDefault();
    setAuthError(null);
    setAuthStatus(null);
    setAuthBusy(true);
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
      await onAuthenticated({
        apiBaseUrl: activeCloud.apiBaseUrl,
        user: session.user,
        expiresAt: session.expiresAt,
      });
    } catch (err) {
      setAuthError(authErrorKey(err));
    } finally {
      setAuthBusy(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-6 text-foreground">
      <div className="grid w-full max-w-4xl gap-6 md:grid-cols-2">
        <div className="flex flex-col justify-between rounded-xl border border-border bg-card p-7">
          <div className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center gap-2.5">
              <LanguageSelect />
              <strong className="text-lg font-bold tracking-tight">{t("cockpit.title")}</strong>
              <Badge tone={connected ? "success" : "warning"} dot live={connected}>
                {connected ? t("cockpit.connected") : t("setup.offline")}
              </Badge>
            </div>
            <h1 className="text-2xl font-bold tracking-tight">{t("setup.unlock")}</h1>
            <p className="text-sm leading-relaxed text-muted-foreground">{t("setup.intro")}</p>

            <div className="mt-2 flex flex-col gap-2.5 text-xs text-muted-foreground">
              <div className="rounded-lg border border-border bg-muted/25 p-3">
                <div className="font-semibold text-foreground">{t("setup.uds")}</div>
                <div>{t("setup.udsText")}</div>
              </div>
              <div className="rounded-lg border border-border bg-muted/25 p-3">
                <div className="font-semibold text-foreground">{t("setup.isolation")}</div>
                <div>{t("setup.isolationText")}</div>
              </div>
              <div className="rounded-lg border border-border bg-muted/25 p-3">
                <div className="font-semibold text-foreground">{t("setup.approvals")}</div>
                <div>{t("setup.approvalsText")}</div>
              </div>
            </div>
          </div>

          <div className="mt-6 flex items-center justify-between border-t border-border pt-4 text-xs text-muted-foreground">
            <span>{health ? t("setup.host", { id: health.hostId }) : t("setup.waiting")}</span>
            <span>
              {health?.runnerConnected ? t("setup.runnerReady") : t("setup.runnerChecking")}
            </span>
          </div>
        </div>

        <Panel
          title={authMode === "sign-in" ? t("setup.login") : t("setup.register")}
          description={t("setup.required")}
          actions={
            <div className="flex gap-1">
              <Button
                size="sm"
                variant={authMode === "sign-in" ? "primary" : "ghost"}
                onClick={() => {
                  setAuthMode("sign-in");
                  setAuthError(null);
                }}
              >
                {t("common.signIn")}
              </Button>
              <Button
                size="sm"
                variant={authMode === "sign-up" ? "primary" : "ghost"}
                onClick={() => {
                  setAuthMode("sign-up");
                  setAuthError(null);
                }}
              >
                {t("setup.signUp")}
              </Button>
            </div>
          }
        >
          <div className="flex flex-col gap-4">
            <div className="flex items-center justify-between rounded-md border border-border bg-muted/30 px-2.5 py-1.5 text-xs">
              <span className="text-muted-foreground">{t("setup.endpoint")}</span>
              <div className="flex gap-1">
                <Button
                  size="sm"
                  disabled={authBusy}
                  variant={cloudEnv === "production" ? "primary" : "ghost"}
                  onClick={() => setCloudEnv("production")}
                >
                  kipivo.com
                </Button>
                {allowLocal && (
                  <Button
                    size="sm"
                    disabled={authBusy}
                    variant={cloudEnv === "local" ? "primary" : "ghost"}
                    onClick={() => setCloudEnv("local")}
                  >
                    {t("setup.local")}
                  </Button>
                )}
              </div>
            </div>

            <Button
              variant="primary"
              disabled={authBusy}
              onClick={() => void handleBrowserPkceSignIn()}
            >
              {authBusy
                ? t("setup.waitingLogin")
                : t("setup.browser", { endpoint: t(activeCloud.label) })}
            </Button>

            {pendingBrowserUrl && (
              <div className="rounded-md border border-border bg-muted/30 p-2.5 text-[11px] break-all text-muted-foreground">
                {t("setup.manualLink")}{" "}
                <span className="font-mono text-foreground">{pendingBrowserUrl}</span>
              </div>
            )}

            <div className="flex items-center gap-3 text-xs text-muted-foreground">
              <div className="h-px flex-1 bg-border" />
              <span>{t("setup.alternative")}</span>
              <div className="h-px flex-1 bg-border" />
            </div>

            <form onSubmit={(e) => void handleEmailSubmit(e)} className="flex flex-col gap-3">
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
                    className="rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                  />
                </label>
              )}
              <label className="flex flex-col gap-1 text-xs">
                <span className="font-medium text-foreground">{t("common.email")}</span>
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@company.com"
                  autoComplete="email"
                  required
                  className="rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                />
              </label>
              <label className="flex flex-col gap-1 text-xs">
                <span className="font-medium text-foreground">{t("common.password")}</span>
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={
                    authMode === "sign-up" ? t("setup.minPassword") : t("setup.password")
                  }
                  autoComplete={authMode === "sign-up" ? "new-password" : "current-password"}
                  maxLength={128}
                  minLength={authMode === "sign-up" ? 10 : 1}
                  required
                  className="rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                />
              </label>

              {authStatus && (
                <p className="text-xs text-primary" role="status">
                  {t(authStatus)}
                </p>
              )}
              {authError && (
                <p role="alert" className="text-xs text-rose-500">
                  {t(authError)}
                </p>
              )}

              <Button type="submit" variant="secondary" disabled={authBusy}>
                {authMode === "sign-in" ? t("setup.withEmail") : t("setup.create")}
              </Button>
            </form>
          </div>
        </Panel>
      </div>
    </div>
  );
}
