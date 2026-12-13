import { useTranslations, LanguageSelect } from "@kipivo/i18n/desktop";
import type { ProjectKind } from "@kipivo/protocol/domain";
import { Badge, Button, Dialog } from "@kipivo/ui/web";
import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";

import { SignOutAction } from "../settings/account-settings";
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
  const { account, onSignOut, t, step, setStep, wizardBusy } = state;
  const [open, setOpen] = useState(true);
  if (!open)
    return (
      <main className="grid w-full min-h-dvh place-items-center bg-muted/40">
        <Button onClick={() => setOpen(true)} aria-haspopup="dialog">
          {t("desktop.resume")}
        </Button>
      </main>
    );
  return (
    <Dialog
      open
      data-entry={props.onDismiss ? undefined : ""}
      title={t("cockpit.setup")}
      width="36rem"
      className="max-h-[94dvh]"
      closeLabel={t("desktop.close")}
      closeButton={!wizardBusy}
      closeOnBackdrop={false}
      onOpenChange={(next) => {
        if (!next && !wizardBusy) {
          if (props.onDismiss) props.onDismiss();
          else setOpen(false);
        }
      }}
    >
      <div className="space-y-6">
        <nav className="flex flex-wrap gap-1 border-b border-border pb-3">
          {(["stepOne", "stepTwo", "stepThree"] as const).map((item, index) => (
            <Button
              key={item}
              size="sm"
              disabled={wizardBusy}
              variant={step === index + 1 ? "secondary" : "ghost"}
              aria-current={step === index + 1 ? "step" : undefined}
              onClick={() => setStep((index + 1) as 1 | 2 | 3)}
            >
              {index + 1}. {t(`setup.${item}`)}
            </Button>
          ))}
        </nav>
        {step === 1 && <VerifyCore state={state} />}
        {step === 2 && <BindProject state={state} />}
        {step === 3 && <SecurityPreferences state={state} />}
        {!props.onDismiss && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4">
            <span
              className="min-w-0 truncate text-xs text-muted-foreground"
              title={account.user.email}
            >
              {account.user.email}
            </span>
            <LanguageSelect />
            <SignOutAction onSignOut={onSignOut} />
          </div>
        )}
      </div>
    </Dialog>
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
    <div className="flex flex-col gap-4 text-sm">
      <div className="flex items-center justify-between gap-4">
        <h2 className="font-semibold">{t("desktop.device")}</h2>
        <Badge tone={connected ? "success" : "warning"} dot>
          {connected ? t("common.connected") : t("common.offline")}
        </Badge>
      </div>
      {connected && <p className="text-muted-foreground">{t("desktop.ready")}</p>}
      {health && (
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer">
            {t("setup.version")} {health.version}
          </summary>
          <p className="mt-2 break-all">{t("setup.host", { id: health.hostId })}</p>
          <p className="mt-1">
            {t("setup.runner")} {health.runnerConnected ? t("setup.connected") : t("setup.standby")}
          </p>
        </details>
      )}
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
          <Button
            size="sm"
            variant="ghost"
            disabled={wizardBusy}
            onClick={() => void onRefreshCore()}
          >
            {t("setup.retry")}
          </Button>
        </div>
        <div className="flex gap-2">
          <Button size="sm" variant="secondary" disabled={wizardBusy} onClick={() => setStep(2)}>
            {t("setup.continue")}
          </Button>
          <Button
            size="sm"
            disabled={wizardBusy || !connected}
            onClick={() => onCompleteOnboarding(null)}
          >
            {t("bot.start")}
          </Button>
        </div>
      </div>
    </div>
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
    <>
      <p className="text-sm text-muted-foreground">{t("desktop.workspace")}</p>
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
              className="rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground focus:border-ring focus:outline-hidden"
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
              className="rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground focus:border-ring focus:outline-hidden"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="font-medium text-foreground">{t("setup.type")}</span>
            <select
              value={projectKind}
              onChange={(e) => setProjectKind(e.target.value as ProjectKind)}
              className="rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground focus:border-ring focus:outline-hidden"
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
            className="rounded-md border border-border bg-background px-3 py-2 font-mono text-xs text-foreground focus:border-ring focus:outline-hidden"
          />
        </label>

        {wizardError && <p className="text-rose-500">{wizardError}</p>}

        <div className="flex items-center justify-between pt-2">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={wizardBusy}
            onClick={() => setStep(1)}
          >
            {t("setup.back")}
          </Button>
          <Button type="submit" size="sm" variant="primary" disabled={wizardBusy}>
            {wizardBusy ? t("setup.saving") : t("setup.save")}
          </Button>
        </div>
      </form>
    </>
  );
}

function SecurityPreferences({ state }: { state: SetupState }) {
  const {
    onCompleteOnboarding,
    t,
    wizardBusy,
    setStep,
    selectedWsId,
    registeredProjectId,
    keepAlive,
    handleToggleKeepAlive,
  } = state;
  return (
    <>
      <div className="flex flex-col gap-3 text-xs text-muted-foreground">
        <div className="space-y-1 text-sm leading-relaxed">
          <div className="font-semibold text-foreground">{t("setup.policy")}</div>
          <div>{t("setup.policyText")}</div>
        </div>
        <div className="space-y-1 text-sm leading-relaxed">
          <div className="font-semibold text-foreground">{t("setup.kernel")}</div>
          <div>{t("setup.kernelText")}</div>
        </div>

        <label className="flex items-center gap-2 py-2 text-foreground">
          <input
            type="checkbox"
            checked={keepAlive}
            onChange={(e) => void handleToggleKeepAlive(e.target.checked)}
          />
          <span>{t("setup.tray")}</span>
        </label>

        <div className="flex items-center justify-between pt-2">
          <Button size="sm" variant="secondary" disabled={wizardBusy} onClick={() => setStep(2)}>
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
    </>
  );
}
