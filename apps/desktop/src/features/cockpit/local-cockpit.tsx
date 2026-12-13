import { useStore } from "zustand";
import { useEffect, type ComponentProps } from "react";
import type { createWorkspaceStore } from "../../stores/workspace-store";
import { WorkspaceTerminal } from "./workspace-terminal";
import { isTauriRuntime } from "../../adapters/desktop-session";
import { BotWorkbench } from "../bot/bot-workbench";
import { DesktopApproval } from "./desktop-approval";
import { BotPane } from "../bot/bot-pane";
import { closePane, selectTab } from "@kipivo/features/cockpit";
import {
  CheckpointTimelinePane,
  CockpitLayoutView,
  DiffReviewPane,
  GoalsMemoryPane,
} from "@kipivo/features/cockpit/web";

import { Button } from "@kipivo/ui/web";
import { SettingsDialog } from "../settings/settings-dialog";
import { canSteerRun } from "../../lib/task-target";
import { CockpitHeader } from "./cockpit-header";
import { CockpitSidebar } from "./cockpit-sidebar";
import { RunChat } from "./run-chat";

import { useLocalCockpit } from "./use-local-cockpit";
export function LocalCockpit(props: Parameters<typeof useLocalCockpit>[0]) {
  const state = useLocalCockpit(props);
  useEffect(() => {
    if (!state.ready) return;
    const ready = state;
    function onKeyDown(event: KeyboardEvent) {
      if (event.isComposing || event.altKey || !(event.metaKey || event.ctrlKey)) return;
      if (document.querySelector("dialog[open]")) return;
      if (event.key === ",") {
        event.preventDefault();
        ready.setPanel("models");
        return;
      }
      if (event.shiftKey) return;
      if (event.key === "1" && ready.connected) {
        event.preventDefault();
        ready.header.selectWorkspace();
        ready.setBotsOpen(true);
      } else if (event.key === "2") {
        event.preventDefault();
        ready.setDeskOpen(true);
      } else if (event.key === "3" && ready.connected) {
        event.preventDefault();
        if (ready.selected) ready.setBotsOpen(false);
        else if (ready.header.workspaces[0])
          ready.header.selectWorkspace(ready.header.workspaces[0].id);
        else ready.setPanel("setup");
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [state]);
  if (!state.ready) return state.onboarding;
  const {
    snapshot: {
      syncWorkspaceState,
      runs,
      inbox,
      activeWorkspaceId,
      setActiveRunId,
      activeRunId,
      store: workspace,
    },
    runCommands: { handleApprovalRespond, handleCancelRun, refreshAfterCommand, steerEnabled },
    reviewState: {
      review,
      reviewAction,
      reviewFailed,
      parsedDiff,
      reviewComments,
      handleSubmitReviewComment,
      handleResolveReviewComment,
      handleCheckpointFork,
      handleCheckpointRestore,
    },
    panes: { cockpit, setCockpit, splitTerminal },
    stream: { store: stream, terminalEpoch },
    statusBanner,
    searchSummary,
    setStatusBanner,
    dismissNotice,
    t,
    deskOpen,
    otherApprovals,
    client,
    selected,
    showingBots,
    activity,
    account,
    setPanel,
    setBotsOpen,
    openDestination,
    setDeskOpen,
    activateBot,
    openChat,
    refreshLocalCore,
    destination,
    connected,
    setInlineRunIds,
    profiles,
    taskProject,
    handleCreateGoal,
    handleResolveMemoryConflict,
    settingsTab,
    health,
    header,
    sidebar,
    runChat,
  } = state;
  return (
    <div className="flex h-screen flex-col bg-background text-foreground">
      <CockpitHeader {...header} />
      {(statusBanner || searchSummary) && (
        <div className="flex items-center justify-between border-b border-border bg-accent/65 px-4 py-1.5 text-xs text-accent-foreground">
          <span className="break-all font-medium">{statusBanner ?? searchSummary}</span>
          <Button size="sm" variant="ghost" onClick={dismissNotice}>
            {t("cockpit.dismiss")}
          </Button>
        </div>
      )}
      {!deskOpen && otherApprovals.length > 0 && (
        <div className="flex max-h-[40vh] shrink-0 flex-col gap-2 overflow-auto px-4 pt-2">
          {otherApprovals.map((apr) => (
            <DesktopApproval
              rpc={client.rpc}
              key={apr.id}
              onRefresh={() => syncWorkspaceState(apr.workspaceId)}
              allowAlways={selected ? undefined : false}
              approval={apr}
              onRespond={handleApprovalRespond}
            />
          ))}
        </div>
      )}
      <div
        className={
          showingBots || deskOpen ? "flex min-h-0 flex-1" : "flex min-h-0 flex-1 gap-2.5 p-2.5"
        }
      >
        {!showingBots && !deskOpen && <CockpitSidebar {...sidebar} />}
        <section className="flex min-h-0 min-w-0 flex-1">
          {deskOpen ? (
            <BotWorkbench
              activity={activity}
              rpc={client.rpc}
              userId={account.user.id}
              onSettings={() => setPanel("models")}
              onOpen={(link) => {
                setBotsOpen(true);
                openDestination(link);
              }}
              onRun={(ws, run) => {
                setDeskOpen(false);
                activateBot(ws, run);
              }}
              onChat={openChat}
              onReconnect={() => void refreshLocalCore()}
            />
          ) : showingBots ? (
            <BotPane
              stream={stream}
              key={JSON.stringify([account.user.id, destination?.id])}
              destination={destination}
              userId={account.user.id}
              onActivate={activateBot}
              rpc={client.rpc}
              runs={runs}
              approvals={inbox.pending}
              onRespond={handleApprovalRespond}
              onSteer={async (run, message, mode) => {
                if (!connected || run.workspaceId !== activeWorkspaceId || !canSteerRun(run))
                  return false;
                const result = await client.sendCommand({
                  workspaceId: run.workspaceId,
                  expectedVersion: run.version,
                  body: { type: "run.steer", runId: run.id, message, mode },
                });
                return result.ok && result.data.directiveReceived === true;
              }}
              onCancelRun={handleCancelRun}
              onVisibleRuns={setInlineRunIds}
              onRefresh={() => {
                if (activeWorkspaceId) refreshAfterCommand(activeWorkspaceId);
              }}
              profiles={profiles ?? []}
              onSettings={() => setPanel("models")}
              onRun={(runId) => {
                setBotsOpen(false);
                setActiveRunId(runId);
                if (activeWorkspaceId) refreshAfterCommand(activeWorkspaceId);
              }}
            />
          ) : (
            <CockpitLayoutView
              node={cockpit.root}
              focusedPaneId={cockpit.focusedPaneId}
              onSelectTab={(paneId, tabId) => setCockpit((s) => selectTab(s, paneId, tabId))}
              onSplitPane={(paneId, dir) => void splitTerminal(paneId, dir)}
              onClosePane={(paneId) => setCockpit((s) => closePane(s, paneId))}
              renderTabContent={(tab) => {
                if (tab.kind === "pty") {
                  if (!taskProject || !connected) return <p>{t("cockpit.terminalUnavailable")}</p>;
                  return (
                    <WorkspaceTerminal
                      key={JSON.stringify([taskProject.id, tab.id, terminalEpoch])}
                      project={taskProject}
                      client={client}
                      preferred={tab.resourceId}
                      stream={stream}
                    />
                  );
                }
                if (tab.kind === "diff") {
                  const run = runs.find((r) => r.id === activeRunId);
                  const ready =
                    !!review?.digest && review.runId === activeRunId && run?.status === "succeeded";
                  const checkStatus =
                    review?.digest && run?.lastCheck?.digest === review.digest
                      ? run.lastCheck.status
                      : undefined;
                  return (
                    <div className="flex h-full min-h-0 flex-col">
                      <div className="flex items-center gap-2 p-2 text-xs">
                        <Button
                          size="sm"
                          disabled={!ready || checkStatus === "running"}
                          onClick={() => void reviewAction()}
                        >
                          {t("cockpit.checks")}
                        </Button>
                        <Button
                          size="sm"
                          disabled={
                            !ready ||
                            !review?.diff ||
                            (checkStatus !== "passed" && checkStatus !== "unconfigured")
                          }
                          onClick={() => void reviewAction("squash")}
                        >
                          {t("cockpit.merge")}
                        </Button>
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => {
                            if (activeWorkspaceId) void syncWorkspaceState(activeWorkspaceId);
                          }}
                        >
                          {t("common.refresh")}
                        </Button>
                        <span>
                          {!run
                            ? t("cockpit.selectRun")
                            : reviewFailed
                              ? t("cockpit.reviewError")
                              : review?.source === "unavailable"
                                ? t("cockpit.unavailable")
                                : !review
                                  ? t("cockpit.loading")
                                  : checkStatus
                                    ? t(`status.${checkStatus}`)
                                    : t("cockpit.unchecked")}
                        </span>
                      </div>
                      <DiffReviewPane
                        key={activeRunId}
                        canSteer={steerEnabled}
                        files={parsedDiff}
                        comments={reviewComments}
                        onSubmitComment={(sub) => void handleSubmitReviewComment(sub)}
                        onResolveComment={(c) => void handleResolveReviewComment(c)}
                      />
                    </div>
                  );
                }
                if (tab.kind === "checkpoints") {
                  return (
                    <WorkspaceTimeline
                      store={workspace}
                      onFork={(cp) => void handleCheckpointFork(cp)}
                      onRestore={(cp) => void handleCheckpointRestore(cp)}
                      onMerge={(strategy) => void reviewAction(strategy)}
                    />
                  );
                }
                if (tab.kind === "goals") {
                  return (
                    <WorkspaceGoals
                      store={workspace}
                      onCreateGoal={(title) => void handleCreateGoal(title)}
                      onResolveMemoryConflict={(k, v) => void handleResolveMemoryConflict(k, v)}
                    />
                  );
                }
                return <RunChat {...runChat} />;
              }}
            />
          )}
        </section>
      </div>
      {state.onboarding}
      <SettingsDialog
        account={account}
        tab={settingsTab}
        isTauri={isTauriRuntime()}
        health={health}
        client={client}
        onNavigate={setPanel}
        onSignOut={state.handleSignOut}
        onStatusMessage={setStatusBanner}
      />
    </div>
  );
}

type WorkspaceSource = { store: ReturnType<typeof createWorkspaceStore>["store"] };
function WorkspaceTimeline({
  store,
  ...actions
}: WorkspaceSource & Omit<ComponentProps<typeof CheckpointTimelinePane>, "checkpoints">) {
  const checkpoints = useStore(store, (s) => s.checkpoints);
  return <CheckpointTimelinePane checkpoints={checkpoints} {...actions} />;
}
function WorkspaceGoals({
  store,
  ...actions
}: WorkspaceSource & Omit<ComponentProps<typeof GoalsMemoryPane>, "goals" | "memory">) {
  const goals = useStore(store, (s) => s.goals);
  const memory = useStore(store, (s) => s.memory);
  return <GoalsMemoryPane goals={goals} memory={memory} {...actions} />;
}
