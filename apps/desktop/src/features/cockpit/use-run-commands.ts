import { useState, useMemo, type RefObject } from "react";
import type { KipivoClient } from "@kipivo/client";
import { useTranslations } from "@kipivo/i18n/desktop";
import type { Approval, ModelSelectionMode, Project, Run } from "@kipivo/protocol/domain";
import { isTauriRuntime } from "../../adapters/desktop-session";
import { createTaskDispatcher } from "../../lib/task-dispatch";
import { canSteerRun, resolveModel, type composerModels } from "../../lib/task-target";

export type CockpitCommandContext = {
  client: KipivoClient;
  connected: boolean;
  activeWorkspaceId: string | null;
  activeRunId: string;
  setStatusBanner: (message: string) => void;
  appendRunMessage: (runId: string, line: string) => void;
  syncWorkspaceState: (workspaceId: string) => Promise<void>;
};
type RunCommands = CockpitCommandContext & {
  activeRun?: Run;
  models: ReturnType<typeof composerModels> | null;
  selected?: string;
  taskProject?: Project;
  modelSelectionMode: ModelSelectionMode;
  syncWorkspace: RefObject<string | undefined>;
  setActiveRunId: (id: string) => void;
};

export function useRunCommands({
  client,
  connected,
  activeWorkspaceId,
  activeRunId,
  setStatusBanner,
  appendRunMessage,
  syncWorkspaceState,
  activeRun,
  models,
  selected,
  taskProject,
  modelSelectionMode,
  syncWorkspace,
  setActiveRunId,
}: RunCommands) {
  const t = useTranslations();
  const dispatchTask = useMemo(() => createTaskDispatcher(client), [client]);
  const [steerDrafts, setSteerDrafts] = useState<Record<string, string>>({});
  const [steerPending, setSteerPending] = useState(false);
  const steerEnabled = connected && canSteerRun(activeRun);
  const steerInput = steerDrafts[activeRunId] ?? "";

  function editSteer(value: string) {
    setSteerDrafts((prev) => ({ ...prev, [activeRunId]: value }));
  }
  // A refresh failure must not turn an accepted command into a retryable submission.
  function refreshAfterCommand(workspaceId: string) {
    void syncWorkspaceState(workspaceId).catch(() => setStatusBanner(t("cockpit.refreshError")));
  }

  async function handleSendPrompt(message: string, { model }: { model: string }) {
    const mode = modelSelectionMode;
    if (!isTauriRuntime()) {
      appendRunMessage(activeRunId, `[${model} · ${mode}] ${message}`);
      return true;
    }
    if (!connected || !activeWorkspaceId || !taskProject) {
      setStatusBanner(t("cockpit.sendUnavailable"));
      return false;
    }

    const selection = resolveModel(mode, model, models ?? []);
    if (!selection) {
      setStatusBanner(t("cockpit.modelsError"));
      return false;
    }
    const modelLabel = selection.modelProfile ?? t("cockpit.auto");
    try {
      const runRes = await dispatchTask({
        workspaceId: activeWorkspaceId,
        projectId: taskProject.id,
        prompt: message,
        ...selection,
      });
      if (syncWorkspace.current !== activeWorkspaceId) return runRes.ok;
      if (!runRes.ok) {
        setStatusBanner(runRes.message);
        return false;
      }
      const runId = String(runRes.data.runId);
      setActiveRunId(runId);
      appendRunMessage(runId, `[${modelLabel} · ${mode}] ${message}`);
      setStatusBanner(t("cockpit.dispatched", { run: runId, model: modelLabel, mode }));
      refreshAfterCommand(activeWorkspaceId);
      return true;
    } catch {
      setStatusBanner(t("cockpit.sendError"));
      return false;
    }
  }

  async function handleCancelRun(run: Pick<Run, "id" | "version">) {
    if (!connected || !activeWorkspaceId) return;
    try {
      const res = await client.sendCommand({
        workspaceId: activeWorkspaceId,
        expectedVersion: run.version,
        body: { type: "run.cancel", runId: run.id, reason: "Cancelled by user in Desktop" },
      });
      if (res.ok) {
        appendRunMessage(run.id, t("cockpit.cancelLog"));
        setStatusBanner(t("cockpit.cancelRequested", { run: run.id }));
      } else {
        setStatusBanner(t("cockpit.cancelError", { message: res.message }));
      }
    } catch {
      setStatusBanner(t("cockpit.sendError"));
    } finally {
      refreshAfterCommand(activeWorkspaceId);
    }
  }

  async function handleLiveSteer(mode: "queue" | "interrupt") {
    const directive = steerInput.trim();
    if (!directive || !steerEnabled || !activeWorkspaceId || steerPending) return;
    setSteerPending(true);
    try {
      const result = await client.sendCommand({
        workspaceId: activeWorkspaceId,
        expectedVersion: activeRun?.version,
        body: { type: "run.steer", runId: activeRunId, message: directive, mode },
      });
      if (!result.ok) {
        setStatusBanner(result.message);
        return;
      }
      if (result.data.directiveReceived !== true) {
        setStatusBanner(t("preview.unconfirmed"));
        return;
      }
      setSteerDrafts((prev) => ({ ...prev, [activeRunId]: "" }));
      appendRunMessage(activeRunId, `[steer:${mode}] ${directive}`);
      setStatusBanner(t("cockpit.steer", { mode, run: activeRunId }));
    } catch {
      setStatusBanner(t("cockpit.steerError"));
    } finally {
      setSteerPending(false);
    }
  }

  async function handleApprovalRespond(
    approval: Approval,
    decision: "allow" | "deny",
    always?: boolean,
  ) {
    if (!connected || !activeWorkspaceId || approval.workspaceId !== activeWorkspaceId)
      throw new Error("Approval workspace changed");
    if (!(Date.now() < Date.parse(approval.expiresAt))) {
      refreshAfterCommand(activeWorkspaceId);
      throw new Error("Approval expired");
    }
    const result = await client.sendCommand({
      workspaceId: activeWorkspaceId,
      expectedVersion: approval.version,
      body: {
        type: "approval.respond",
        approvalId: approval.id,
        decision,
        digest: approval.digest,
        scopeGrant: selected && always ? "run" : "once",
      },
    });
    refreshAfterCommand(activeWorkspaceId);
    if (!result.ok) throw new Error(result.code);
  }

  return {
    steerInput,
    steerPending,
    steerEnabled,
    editSteer,
    handleSendPrompt,
    handleCancelRun,
    handleLiveSteer,
    handleApprovalRespond,
    refreshAfterCommand,
  };
}
