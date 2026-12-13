import { useTranslations, LanguageSelect } from "@kipivo/i18n/desktop";
import type { ProjectKind } from "@kipivo/protocol/domain";
import { Badge, Button, Panel } from "@kipivo/ui/web";
import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";

import type { DesktopAuthAccount } from "../../lib/desktop-account";
import type { DesktopOnboardingGateProps } from "./onboarding-gate";

type SetupProps = DesktopOnboardingGateProps & { account: DesktopAuthAccount };

function useWorkspaceSetup({
  isTauri,
  connected,
  health,
  workspaces,
  account,
  client,
  onRefreshCore,
  activeWorkspaceId,
  onWorkspaceCreated,
  onCompleteOnboarding,
  onSignOut,
}: SetupProps) {
  const t = useTranslations();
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

  return {
    isTauri,
    connected,
    health,
    workspaces,
    account,
    onRefreshCore,
    onCompleteOnboarding,
    onSignOut,
    t,
    step,
    setStep,
    workspaceName,
    setWorkspaceName,
    projectName,
    setProjectName,
    projectPath,
    setProjectPath,
    projectKind,
    setProjectKind,
    selectedWsId,
    registeredProjectId,
    wizardBusy,
    setWizardBusy,
    wizardError,
    setWizardError,
    keepAlive,
    chooseWorkspace,
    handleCreateWorkspaceAndProject,
    handleToggleKeepAlive,
  };
}

type SetupState = ReturnType<typeof useWorkspaceSetup>;
export function WorkspaceSetup(props: SetupProps) {
  const state = useWorkspaceSetup(props);
  const { account, onSignOut, t, step, setStep } = state;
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

        {step === 1 && <VerifyCore state={state} />}
        {step === 2 && <BindProject state={state} />}
        {step === 3 && <SecurityPreferences state={state} />}
      </div>
    </div>
  );
}

function VerifyCore({ state }: { state: SetupState }) {
  const {
    isTauri,
    connected,
    health,
    account,
    onRefreshCore,
    onCompleteOnboarding,
    t,
    setStep,
    wizardBusy,
    setWizardBusy,
    wizardError,
    setWizardError,
  } = state;
  return (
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
                      setWizardError(err instanceof Error ? err.message : t("setup.startError"));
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
            <Button size="sm" disabled={!connected} onClick={() => onCompleteOnboarding(null)}>
              {t("bot.start")}
            </Button>
          </div>
        </div>
      </div>
    </Panel>
  );
}

function BindProject({ state }: { state: SetupState }) {
  const {
    workspaces,
    t,
    setStep,
    workspaceName,
    setWorkspaceName,
    projectName,
    setProjectName,
    projectPath,
    setProjectPath,
    projectKind,
    setProjectKind,
    selectedWsId,
    wizardBusy,
    wizardError,
    chooseWorkspace,
    handleCreateWorkspaceAndProject,
  } = state;
  return (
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
  );
}

function SecurityPreferences({ state }: { state: SetupState }) {
  const {
    onCompleteOnboarding,
    t,
    setStep,
    selectedWsId,
    registeredProjectId,
    keepAlive,
    handleToggleKeepAlive,
  } = state;
  return (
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
  );
}
