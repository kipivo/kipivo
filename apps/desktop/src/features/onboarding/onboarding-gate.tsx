import { allowLocal, localApi, productionApi } from "../../lib/auth-endpoint";
import { useTranslations, LanguageSelect } from "@kipivo/i18n/desktop";
import { authErrorKey, type AuthErrorKey } from "@kipivo/i18n";
import type { AuthUser } from "@kipivo/auth";
import { createAuthClient, startNativeBrowserAuth } from "@kipivo/auth/client";
import type { KipivoClient } from "@kipivo/client";
import type { ProjectKind, Workspace } from "@kipivo/protocol/domain";
import { Badge, Button, Panel } from "@kipivo/ui/web";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useMemo, useRef, useState } from "react";

export interface DesktopAuthAccount {
  user: AuthUser;
  apiBaseUrl: string;
  verifiedAt?: number;
  accessToken?: string;
  expiresAt: string;
}

export interface CoreHealthSnapshot {
  status: "ok";
  version: string;
  hostId: string;
  runnerConnected: boolean;
}

interface LoopbackStartResult {
  callbackId: string;
  redirectUri: string;
}

interface LoopbackPollResult {
  status: string;
  callbackUrl: string | null;
}

export interface DesktopOnboardingGateProps {
  isTauri: boolean;
  connected: boolean;
  health: CoreHealthSnapshot | null;
  workspaces: readonly Workspace[];
  account: DesktopAuthAccount | null;
  client: KipivoClient;
  onAuthenticated: (account: DesktopAuthAccount) => Promise<void>;
  onRefreshCore: () => Promise<void>;
  activeWorkspaceId: string | null;
  onWorkspaceCreated: (workspace: Workspace) => void;
  onCompleteOnboarding: (selectedWorkspaceId: string | null, projectId?: string) => void;
  onSignOut: () => void;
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

export function DesktopOnboardingGate({
  isTauri,
  connected,
  health,
  workspaces,
  account,
  client,
  onAuthenticated,
  onRefreshCore,
  activeWorkspaceId,
  onWorkspaceCreated,
  onCompleteOnboarding,
  onSignOut,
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

  // --- First-Run Wizard state ---
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [workspaceName, setWorkspaceName] = useState<string | null>(null);
  const [projectName, setProjectName] = useState("kipivo");
  const [projectPath, setProjectPath] = useState("");
  const [projectKind, setProjectKind] = useState<ProjectKind>("git");
  // Undefined follows the initial Core snapshot. Null explicitly creates a workspace.
  const [workspaceChoice, setWorkspaceChoice] = useState<string | null>();
  const selectedWsId =
    workspaceChoice === undefined
      ? (activeWorkspaceId ?? workspaces[0]?.id ?? null)
      : workspaceChoice;
  const [registeredProjectId, setRegisteredProjectId] = useState<string>();
  const [wizardBusy, setWizardBusy] = useState(false);
  const [wizardError, setWizardError] = useState<string | null>(null);
  const [keepAlive, setKeepAlive] = useState(true);

  function chooseWorkspace(id: string | null) {
    setWorkspaceChoice(id);
    setRegisteredProjectId(undefined);
  }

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

  async function handleCreateWorkspaceAndProject(e: React.FormEvent) {
    e.preventDefault();
    setWizardError(null);
    if (!connected) {
      setStep(3);
      return;
    }
    setWizardBusy(true);
    try {
      let wsId = selectedWsId;
      if (!wsId) {
        const created = await client.rpc.workspaces.create({
          name: workspaceName?.trim() || t("setup.defaultWorkspace"),
        });
        wsId = created.id;
        chooseWorkspace(created.id);
        onWorkspaceCreated(created);
      }
      if (projectPath.trim()) {
        const project = await client.rpc.projects.register({
          workspaceId: wsId,
          name: projectName.trim() || "main-project",
          kind: projectKind,
          rootPath: projectPath.trim(),
        });
        setRegisteredProjectId(project.id);
        setProjectPath("");
      }
      setStep(3);
    } catch (err) {
      setWizardError(err instanceof Error ? err.message : t("setup.initFailed"));
    } finally {
      setWizardBusy(false);
    }
  }

  async function handleToggleKeepAlive(next: boolean) {
    setKeepAlive(next);
    if (isTauri) {
      try {
        await invoke("kipivo_set_keep_alive", { keepAlive: next });
      } catch {
        // Ignore if running outside Tauri
      }
    }
  }

  // --- MANDATORY AUTH GATE (Not signed in -> cannot enter Cockpit) ---
  if (!account) {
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

  // --- FIRST-RUN 3-STEP ONBOARDING WIZARD (Signed in -> guided setup before Cockpit) ---
  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-6 text-foreground">
      <div className="flex w-full max-w-2xl flex-col gap-5">
        <div className="flex items-center justify-between">
          <div>
            <div className="flex items-center gap-2">
              <strong className="text-lg font-bold">
                {t("setup.welcome", { name: account.user.name })}
              </strong>
              <Badge tone="info">{t("setup.step", { step })}</Badge>
            </div>
            <p className="mt-0.5 text-xs text-muted-foreground">{account.user.email}</p>
          </div>
          <LanguageSelect />
          <Button size="sm" variant="ghost" onClick={onSignOut}>
            {t("common.signOut")}
          </Button>
        </div>

        <div className="grid grid-cols-3 gap-2">
          {[
            { num: 1 as const, label: t("setup.stepOne") },
            { num: 2 as const, label: t("setup.stepTwo") },
            { num: 3 as const, label: t("setup.stepThree") },
          ].map((item) => (
            <button
              key={item.num}
              type="button"
              onClick={() => setStep(item.num)}
              className={`rounded-lg border px-3 py-2 text-left text-xs font-medium transition-colors ${
                step === item.num
                  ? "border-primary bg-primary/10 text-foreground"
                  : step > item.num
                    ? "border-emerald-500/40 bg-emerald-500/10 text-foreground"
                    : "border-border bg-card text-muted-foreground"
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        {step === 1 && (
          <Panel
            title={t("setup.verify")}
            description={t("setup.verifyText")}
            actions={
              <Badge tone={connected ? "success" : "warning"} dot live={connected}>
                {connected ? t("common.connected") : t("common.offline")}
              </Badge>
            }
          >
            <div className="flex flex-col gap-4 text-xs">
              <div className="grid gap-2 rounded-lg border border-border bg-muted/25 p-3 font-mono">
                <div>
                  {t("setup.coreStatus")} {connected ? t("setup.online") : t("setup.notDetected")}
                </div>
                <div>
                  {t("setup.hostId")} {health?.hostId ?? "—"}
                </div>
                <div>
                  {t("setup.version")} {health?.version ?? "—"}
                </div>
                <div>
                  {t("setup.runner")}{" "}
                  {health?.runnerConnected ? t("setup.connected") : t("setup.standby")}
                </div>
              </div>
              {!connected && (
                <div className="flex flex-col gap-2">
                  <p className="text-muted-foreground">
                    {t.rich("setup.launch", {
                      code: (children) => (
                        <code className="rounded bg-muted px-1 py-0.5 font-mono">{children}</code>
                      ),
                    })}
                  </p>
                  {wizardError && <p className="text-rose-500">{wizardError}</p>}
                </div>
              )}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                <div className="flex items-center gap-2">
                  {isTauri && !connected && (
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={wizardBusy}
                      onClick={() => {
                        setWizardBusy(true);
                        setWizardError(null);
                        void invoke("kipivo_auto_start_daemon", { userId: account?.user.id })
                          .then(() => onRefreshCore())
                          .catch((err) => {
                            setWizardError(
                              err instanceof Error ? err.message : t("setup.startError"),
                            );
                          })
                          .finally(() => setWizardBusy(false));
                      }}
                    >
                      {wizardBusy ? t("setup.starting") : t("setup.start")}
                    </Button>
                  )}
                  <Button size="sm" variant="secondary" onClick={() => void onRefreshCore()}>
                    {t("setup.retry")}
                  </Button>
                </div>
                <div className="flex gap-2">
                  <Button size="sm" variant="ghost" onClick={() => setStep(2)}>
                    {t("setup.continue")}
                  </Button>
                  <Button
                    size="sm"
                    disabled={!connected}
                    onClick={() => onCompleteOnboarding(null)}
                  >
                    {t("bot.start")}
                  </Button>
                </div>
              </div>
            </div>
          </Panel>
        )}

        {step === 2 && (
          <Panel title={t("setup.bind")} description={t("setup.bindText")}>
            <form
              onSubmit={(e) => void handleCreateWorkspaceAndProject(e)}
              className="flex flex-col gap-3.5 text-xs"
            >
              {workspaces.length > 0 ? (
                <div className="flex flex-col gap-1.5">
                  <span className="font-medium text-foreground">{t("setup.existing")}</span>
                  <div className="flex flex-wrap gap-2">
                    {workspaces.map((ws) => (
                      <Button
                        key={ws.id}
                        type="button"
                        size="sm"
                        variant={selectedWsId === ws.id ? "primary" : "secondary"}
                        onClick={() => chooseWorkspace(ws.id)}
                      >
                        {ws.name}
                      </Button>
                    ))}
                    <Button
                      type="button"
                      size="sm"
                      variant={selectedWsId === null ? "primary" : "ghost"}
                      onClick={() => chooseWorkspace(null)}
                    >
                      {t("setup.newWorkspace")}
                    </Button>
                  </div>
                </div>
              ) : null}

              {selectedWsId === null && (
                <label className="flex flex-col gap-1">
                  <span className="font-medium text-foreground">{t("setup.workspaceName")}</span>
                  <input
                    type="text"
                    value={workspaceName ?? t("setup.defaultWorkspace")}
                    onChange={(e) => setWorkspaceName(e.target.value)}
                    placeholder={t("setup.example")}
                    required
                    className="rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                  />
                </label>
              )}

              <div className="grid gap-3 md:grid-cols-2">
                <label className="flex flex-col gap-1">
                  <span className="font-medium text-foreground">{t("setup.projectName")}</span>
                  <input
                    type="text"
                    value={projectName}
                    onChange={(e) => setProjectName(e.target.value)}
                    placeholder="my-repo"
                    className="rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="font-medium text-foreground">{t("setup.type")}</span>
                  <select
                    value={projectKind}
                    onChange={(e) => setProjectKind(e.target.value as ProjectKind)}
                    className="rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                  >
                    <option value="git">{t("setup.git")}</option>
                    <option value="directory">{t("setup.directory")}</option>
                  </select>
                </label>
              </div>

              <label className="flex flex-col gap-1">
                <span className="font-medium text-foreground">{t("setup.root")}</span>
                <input
                  type="text"
                  value={projectPath}
                  onChange={(e) => setProjectPath(e.target.value)}
                  placeholder="/Users/you/Git/my-repo"
                  className="rounded-md border border-border bg-background px-3 py-2 font-mono text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                />
              </label>

              {wizardError && <p className="text-rose-500">{wizardError}</p>}

              <div className="flex items-center justify-between pt-2">
                <Button type="button" size="sm" variant="ghost" onClick={() => setStep(1)}>
                  {t("setup.back")}
                </Button>
                <Button type="submit" size="sm" variant="primary" disabled={wizardBusy}>
                  {wizardBusy ? t("setup.saving") : t("setup.save")}
                </Button>
              </div>
            </form>
          </Panel>
        )}

        {step === 3 && (
          <Panel title={t("setup.security")} description={t("setup.securityText")}>
            <div className="flex flex-col gap-3 text-xs text-muted-foreground">
              <div className="rounded-lg border border-border bg-muted/25 p-3">
                <div className="font-semibold text-foreground">{t("setup.policy")}</div>
                <div>{t("setup.policyText")}</div>
              </div>
              <div className="rounded-lg border border-border bg-muted/25 p-3">
                <div className="font-semibold text-foreground">{t("setup.kernel")}</div>
                <div>{t("setup.kernelText")}</div>
              </div>

              <label className="flex items-center gap-2 rounded-lg border border-border bg-card p-3 text-foreground">
                <input
                  type="checkbox"
                  checked={keepAlive}
                  onChange={(e) => void handleToggleKeepAlive(e.target.checked)}
                />
                <span>{t("setup.tray")}</span>
              </label>

              <div className="flex items-center justify-between pt-2">
                <Button size="sm" variant="ghost" onClick={() => setStep(2)}>
                  {t("setup.back")}
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => onCompleteOnboarding(selectedWsId, registeredProjectId)}
                >
                  {t("setup.enter")}
                </Button>
              </div>
            </div>
          </Panel>
        )}
      </div>
    </div>
  );
}
