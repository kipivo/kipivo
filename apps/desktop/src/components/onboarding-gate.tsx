import type { AuthUser } from "@kipivo/auth";
import { createAuthClient, startNativeBrowserAuth } from "@kipivo/auth/client";
import type { KipivoClient } from "@kipivo/client";
import type { ProjectKind, Workspace } from "@kipivo/protocol/domain";
import { Badge, Button, Panel } from "@kipivo/ui/web";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useMemo, useRef, useState } from "react";

export interface DesktopAuthAccount {
  user: AuthUser;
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
  onAuthenticated: (account: DesktopAuthAccount) => void;
  onRefreshCore: () => Promise<void>;
  onWorkspaceCreated: (workspace: Workspace) => Promise<void>;
  onCompleteOnboarding: (selectedWorkspaceId: string | null) => void;
  onSignOut: () => void;
}

const CLOUD_ENVIRONMENTS = {
  production: {
    label: "Cloud (kipivo.com)",
    webOrigin: "https://kipivo.com",
    apiBaseUrl: "https://api.kipivo.com",
  },
  local: {
    label: "Local Dev (127.0.0.1)",
    webOrigin: "http://127.0.0.1:3000",
    apiBaseUrl: "",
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
  onWorkspaceCreated,
  onCompleteOnboarding,
  onSignOut,
}: DesktopOnboardingGateProps) {
  const [cloudEnv, setCloudEnv] = useState<"production" | "local">("production");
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
  const [authStatus, setAuthStatus] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [pendingBrowserUrl, setPendingBrowserUrl] = useState<string | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // --- First-Run Wizard state ---
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [workspaceName, setWorkspaceName] = useState("My Local Workspace");
  const [projectName, setProjectName] = useState("kipivo");
  const [projectPath, setProjectPath] = useState("");
  const [projectKind, setProjectKind] = useState<ProjectKind>("git");
  const [selectedWsId, setSelectedWsId] = useState<string | null>(workspaces[0]?.id ?? null);
  const [wizardBusy, setWizardBusy] = useState(false);
  const [wizardError, setWizardError] = useState<string | null>(null);
  const [keepAlive, setKeepAlive] = useState(true);

  useEffect(() => {
    if (!selectedWsId && workspaces[0]) {
      setSelectedWsId(workspaces[0].id);
    }
  }, [selectedWsId, workspaces]);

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
        setAuthStatus(
          "System browser opened. Complete sign-in there—Kipivo will unlock automatically.",
        );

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
                  setAuthError(parsed.reason);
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
                onAuthenticated({
                  user: exchanged.user,
                  accessToken: exchanged.accessToken,
                  expiresAt: exchanged.expiresAt,
                });
              } else if (polled.status === "timeout" || polled.status === "unknown") {
                if (pollTimerRef.current) clearInterval(pollTimerRef.current);
                setAuthError("Browser sign-in timed out. Please try again.");
                setAuthBusy(false);
              }
            } catch (err) {
              if (pollTimerRef.current) clearInterval(pollTimerRef.current);
              setAuthError(
                err instanceof Error ? err.message : "Failed to complete PKCE exchange.",
              );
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
      setAuthStatus("Browser tab opened. Or sign in directly with email below.");
      setAuthBusy(false);
    } catch (err) {
      setAuthError(
        err instanceof Error
          ? err.message
          : "Could not launch system browser. Use email sign-in below.",
      );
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
      onAuthenticated({
        user: session.user,
        expiresAt: session.expiresAt,
      });
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Authentication failed");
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
          name: workspaceName.trim() || "My Local Workspace",
        });
        wsId = created.id;
        setSelectedWsId(created.id);
        await onWorkspaceCreated(created);
      }
      if (projectPath.trim()) {
        await client.rpc.projects.register({
          workspaceId: wsId,
          name: projectName.trim() || "main-project",
          kind: projectKind,
          rootPath: projectPath.trim(),
        });
      }
      setStep(3);
    } catch (err) {
      setWizardError(err instanceof Error ? err.message : "Failed to initialize workspace");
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
              <div className="flex items-center gap-2.5">
                <strong className="text-lg font-bold tracking-tight">Kipivo Cockpit</strong>
                <Badge tone={connected ? "success" : "warning"} dot live={connected}>
                  {connected ? "Local Core UDS Connected" : "Local Core Offline"}
                </Badge>
              </div>
              <h1 className="text-2xl font-bold tracking-tight">
                Sign in to unlock your local-first agent workspace
              </h1>
              <p className="text-sm leading-relaxed text-muted-foreground">
                Your machine stays the single source of truth. Cloud sign-in verifies your account
                identity for device pairing and lost-device revocation—your code, prompts, and E2EE
                keys never leave your device.
              </p>

              <div className="mt-2 flex flex-col gap-2.5 text-xs text-muted-foreground">
                <div className="rounded-lg border border-border bg-muted/25 p-3">
                  <div className="font-semibold text-foreground">1. Local UDS 0600 Authority</div>
                  <div>Core runs on Node 24 SQLite + FTS5 with zero TCP ports exposed.</div>
                </div>
                <div className="rounded-lg border border-border bg-muted/25 p-3">
                  <div className="font-semibold text-foreground">2. Rust kipivod Isolation</div>
                  <div>Git worktrees, base_sha checks, and persistent headless VT terminals.</div>
                </div>
                <div className="rounded-lg border border-border bg-muted/25 p-3">
                  <div className="font-semibold text-foreground">3. Digest-Bound Approvals</div>
                  <div>Every shell command, MCP action, and skill script passes PolicyEngine.</div>
                </div>
              </div>
            </div>

            <div className="mt-6 flex items-center justify-between border-t border-border pt-4 text-xs text-muted-foreground">
              <span>{health ? `Host: ${health.hostId}` : "Waiting for Local Core..."}</span>
              <span>{health?.runnerConnected ? "Runner Ready" : "Checking Runner"}</span>
            </div>
          </div>

          <Panel
            title={authMode === "sign-in" ? "Sign in to Kipivo" : "Create your Kipivo account"}
            description="Authentication is required before entering Kipivo Cockpit."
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
                  Sign In
                </Button>
                <Button
                  size="sm"
                  variant={authMode === "sign-up" ? "primary" : "ghost"}
                  onClick={() => {
                    setAuthMode("sign-up");
                    setAuthError(null);
                  }}
                >
                  Sign Up
                </Button>
              </div>
            }
          >
            <div className="flex flex-col gap-4">
              <div className="flex items-center justify-between rounded-md border border-border bg-muted/30 px-2.5 py-1.5 text-xs">
                <span className="text-muted-foreground">Cloud Endpoint</span>
                <div className="flex gap-1">
                  <Button
                    size="sm"
                    variant={cloudEnv === "production" ? "primary" : "ghost"}
                    onClick={() => setCloudEnv("production")}
                  >
                    kipivo.com
                  </Button>
                  <Button
                    size="sm"
                    variant={cloudEnv === "local" ? "primary" : "ghost"}
                    onClick={() => setCloudEnv("local")}
                  >
                    Local Dev
                  </Button>
                </div>
              </div>

              <Button
                variant="primary"
                disabled={authBusy}
                onClick={() => void handleBrowserPkceSignIn()}
              >
                {authBusy
                  ? "Waiting for browser sign-in..."
                  : `Continue in System Browser (${activeCloud.label})`}
              </Button>

              {pendingBrowserUrl && (
                <div className="rounded-md border border-border bg-muted/30 p-2.5 text-[11px] break-all text-muted-foreground">
                  If the browser did not open automatically:{" "}
                  <span className="font-mono text-foreground">{pendingBrowserUrl}</span>
                </div>
              )}

              <div className="flex items-center gap-3 text-xs text-muted-foreground">
                <div className="h-px flex-1 bg-border" />
                <span>or continue with email</span>
                <div className="h-px flex-1 bg-border" />
              </div>

              <form onSubmit={(e) => void handleEmailSubmit(e)} className="flex flex-col gap-3">
                {authMode === "sign-up" && (
                  <label className="flex flex-col gap-1 text-xs">
                    <span className="font-medium text-foreground">Full name</span>
                    <input
                      type="text"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="Zack"
                      required
                      className="rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                    />
                  </label>
                )}
                <label className="flex flex-col gap-1 text-xs">
                  <span className="font-medium text-foreground">Email</span>
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@company.com"
                    required
                    className="rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                  />
                </label>
                <label className="flex flex-col gap-1 text-xs">
                  <span className="font-medium text-foreground">Password</span>
                  <input
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={
                      authMode === "sign-up" ? "At least 10 characters" : "Enter your password"
                    }
                    minLength={authMode === "sign-up" ? 10 : 1}
                    required
                    className="rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                  />
                </label>

                {authStatus && <p className="text-xs text-primary">{authStatus}</p>}
                {authError && <p className="text-xs text-rose-500">{authError}</p>}

                <Button type="submit" variant="secondary" disabled={authBusy}>
                  {authMode === "sign-in" ? "Sign In with Email" : "Create Account & Continue"}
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
              <strong className="text-lg font-bold">Welcome to Kipivo, {account.user.name}</strong>
              <Badge tone="info">First-Run Setup · Step {step}/3</Badge>
            </div>
            <p className="mt-0.5 text-xs text-muted-foreground">{account.user.email}</p>
          </div>
          <Button size="sm" variant="ghost" onClick={onSignOut}>
            Sign Out
          </Button>
        </div>

        <div className="grid grid-cols-3 gap-2">
          {[
            { num: 1 as const, label: "1. Local Host & Runner" },
            { num: 2 as const, label: "2. Workspace & Project" },
            { num: 3 as const, label: "3. Guardrails & Launch" },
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
            title="Step 1 · Verify Local Core & Rust Runner"
            description="Kipivo executes tasks locally over Unix Domain Socket (0600) with zero TCP port exposure."
            actions={
              <Badge tone={connected ? "success" : "warning"} dot live={connected}>
                {connected ? "Connected" : "Offline"}
              </Badge>
            }
          >
            <div className="flex flex-col gap-4 text-xs">
              <div className="grid gap-2 rounded-lg border border-border bg-muted/25 p-3 font-mono">
                <div>Core Status: {connected ? "online (UDS)" : "not detected"}</div>
                <div>Host ID: {health?.hostId ?? "—"}</div>
                <div>Core Version: {health?.version ?? "—"}</div>
                <div>
                  Rust Runner (kipivod):{" "}
                  {health?.runnerConnected ? "connected (worktree + PTY ready)" : "standby"}
                </div>
              </div>
              {!connected && (
                <div className="flex flex-col gap-2">
                  <p className="text-muted-foreground">
                    Click <strong>Start Local Core</strong> below to auto-launch your local UDS
                    daemon + Rust Runner without opening a terminal, or run{" "}
                    <code className="rounded bg-muted px-1 py-0.5 font-mono">kipivo serve</code>{" "}
                    manually.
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
                        void invoke("kipivo_auto_start_daemon")
                          .then(() => onRefreshCore())
                          .catch((err) => {
                            setWizardError(
                              err instanceof Error
                                ? err.message
                                : "Failed to auto-start Local Core daemon",
                            );
                          })
                          .finally(() => setWizardBusy(false));
                      }}
                    >
                      {wizardBusy ? "Starting Local Core..." : "Start Local Core"}
                    </Button>
                  )}
                  <Button size="sm" variant="secondary" onClick={() => void onRefreshCore()}>
                    Re-check Local Core
                  </Button>
                </div>
                <Button size="sm" variant="primary" onClick={() => setStep(2)}>
                  Continue to Workspace Setup →
                </Button>
              </div>
            </div>
          </Panel>
        )}

        {step === 2 && (
          <Panel
            title="Step 2 · Create Your Workspace & Bind a Project"
            description="Workspaces isolate policies, skills, goals, and SQLite FTS5 search indexes."
          >
            <form
              onSubmit={(e) => void handleCreateWorkspaceAndProject(e)}
              className="flex flex-col gap-3.5 text-xs"
            >
              {workspaces.length > 0 ? (
                <div className="flex flex-col gap-1.5">
                  <span className="font-medium text-foreground">Existing Local Workspaces</span>
                  <div className="flex flex-wrap gap-2">
                    {workspaces.map((ws) => (
                      <Button
                        key={ws.id}
                        type="button"
                        size="sm"
                        variant={selectedWsId === ws.id ? "primary" : "secondary"}
                        onClick={() => setSelectedWsId(ws.id)}
                      >
                        {ws.name}
                      </Button>
                    ))}
                    <Button
                      type="button"
                      size="sm"
                      variant={selectedWsId === null ? "primary" : "ghost"}
                      onClick={() => setSelectedWsId(null)}
                    >
                      + New Workspace
                    </Button>
                  </div>
                </div>
              ) : null}

              {selectedWsId === null && (
                <label className="flex flex-col gap-1">
                  <span className="font-medium text-foreground">Workspace Name</span>
                  <input
                    type="text"
                    value={workspaceName}
                    onChange={(e) => setWorkspaceName(e.target.value)}
                    placeholder="My Engineering Workspace"
                    required
                    className="rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                  />
                </label>
              )}

              <div className="grid gap-3 md:grid-cols-2">
                <label className="flex flex-col gap-1">
                  <span className="font-medium text-foreground">Project Name (optional)</span>
                  <input
                    type="text"
                    value={projectName}
                    onChange={(e) => setProjectName(e.target.value)}
                    placeholder="my-repo"
                    className="rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="font-medium text-foreground">Project Type</span>
                  <select
                    value={projectKind}
                    onChange={(e) => setProjectKind(e.target.value as ProjectKind)}
                    className="rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                  >
                    <option value="git">Git Repository (Worktree Isolation)</option>
                    <option value="directory">Local Directory (Non-Git)</option>
                  </select>
                </label>
              </div>

              <label className="flex flex-col gap-1">
                <span className="font-medium text-foreground">
                  Local Project Root Path (optional)
                </span>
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
                  ← Back
                </Button>
                <Button type="submit" size="sm" variant="primary" disabled={wizardBusy}>
                  {wizardBusy ? "Saving..." : "Save & Continue →"}
                </Button>
              </div>
            </form>
          </Panel>
        )}

        {step === 3 && (
          <Panel
            title="Step 3 · Security Guardrails & Ready to Launch"
            description="Review how Kipivo keeps your machine safe while agents run autonomously."
          >
            <div className="flex flex-col gap-3 text-xs text-muted-foreground">
              <div className="rounded-lg border border-border bg-muted/25 p-3">
                <div className="font-semibold text-foreground">PolicyEngine & Approval Digests</div>
                <div>
                  High-risk shell commands, MCP mutations, and executable Skill scripts pause for
                  your SHA-256 digest-bound approval before execution.
                </div>
              </div>
              <div className="rounded-lg border border-border bg-muted/25 p-3">
                <div className="font-semibold text-foreground">
                  L3 Immutable Kernel & Online Backups
                </div>
                <div>
                  Kernel files (SOUL.md, .kipivo.toml, Runner, Auth, Policy) cannot be modified
                  automatically. Use SQLite Backup anytime for verified snapshots.
                </div>
              </div>

              <label className="flex items-center gap-2 rounded-lg border border-border bg-card p-3 text-foreground">
                <input
                  type="checkbox"
                  checked={keepAlive}
                  onChange={(e) => void handleToggleKeepAlive(e.target.checked)}
                />
                <span>Keep Local Core alive in menu bar tray when closing the window</span>
              </label>

              <div className="flex items-center justify-between pt-2">
                <Button size="sm" variant="ghost" onClick={() => setStep(2)}>
                  ← Back
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => onCompleteOnboarding(selectedWsId)}
                >
                  Enter Kipivo Cockpit →
                </Button>
              </div>
            </div>
          </Panel>
        )}
      </div>
    </div>
  );
}
