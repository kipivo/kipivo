import { useStore } from "zustand";
import { isTauriRuntime } from "../../adapters/desktop-session";

import { Badge, Button, ChatComposer, Select } from "@kipivo/ui/web";
import type { LocalCockpitState } from "./use-local-cockpit";

export function RunChat({
  selection: {
    modelSelectionMode,
    setModelSelectionMode,
    modelsFailed,
    models,
    pinnedModel,
    setPinnedModel,
  },
  runCommands: {
    handleCancelRun,
    steerEnabled,
    steerPending,
    steerInput,
    editSteer,
    handleLiveSteer,
    handleSendPrompt,
  },
  stream,
  activeRunId,
  t,
  activeRun,
  connected,
  inspectingBotRun,
  projects,
  taskProject,
  setProjectId,
  setOnboardingDone,
  setSettingsOpen,
  ui,
}: NonNullable<LocalCockpitState["runChat"]>) {
  const promptInput = useStore(ui.store, (s) => s.promptInput);
  const activeMessages = useStore(stream, (s) => s.messagesByRun[activeRunId]) ?? [
    t("cockpit.ready"),
  ];
  const activeToolCards = useStore(stream, (s) => s.toolCardsByRun[activeRunId]) ?? [];
  return (
    <div className="flex h-full flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-muted/20 px-2.5 py-1.5 text-xs">
        <div className="flex items-center gap-2">
          <span className="font-mono text-muted-foreground">{activeRunId}</span>
          {activeRun?.resolvedModelId && (
            <Badge tone="info">
              {activeRun.resolvedProvider ?? "model"}/{activeRun.resolvedModelId}
            </Badge>
          )}
          {activeRun && <Badge tone="neutral">{t(`status.${activeRun.status}`)}</Badge>}
        </div>
        <div className="flex items-center gap-1.5">
          <span className="text-[11px] text-muted-foreground">{t("cockpit.modelMode")}</span>
          {(["pinned", "fallback", "auto"] as const).map((m) => (
            <Button
              key={m}
              size="sm"
              variant={modelSelectionMode === m ? "primary" : "ghost"}
              onClick={() => setModelSelectionMode(m)}
            >
              {t(`cockpit.${m}`)}
            </Button>
          ))}
          {activeRun &&
            ["queued", "dispatching", "running", "awaiting_approval"].includes(
              activeRun.status,
            ) && (
              <Button size="sm" variant="secondary" onClick={() => void handleCancelRun(activeRun)}>
                {t("common.cancel")}
              </Button>
            )}
        </div>
      </div>
      <div className="flex flex-1 flex-col gap-2 overflow-auto text-sm text-muted-foreground">
        {activeMessages.map((line, i) => (
          <div key={i} className="rounded-md border border-border bg-muted/20 px-3 py-2">
            {line}
          </div>
        ))}
        {activeRun?.summary && <div>{activeRun.summary}</div>}
        {activeToolCards.length > 0 && (
          <div className="space-y-1.5 pt-1">
            {activeToolCards.map((card) => (
              <details
                key={card.id}
                className="rounded-md border border-border bg-card px-3 py-1.5 text-xs"
              >
                <summary className="flex cursor-pointer items-center justify-between font-mono">
                  <span>
                    {t("cockpit.tool")} {card.toolName}
                  </span>
                  <Badge
                    tone={
                      card.status === "done"
                        ? "success"
                        : card.status === "error"
                          ? "danger"
                          : "info"
                    }
                  >
                    {t(`status.${card.status}`)}
                  </Badge>
                </summary>
                <code className="mt-1.5 block break-all text-[11px] text-muted-foreground">
                  {card.argsPreview}
                </code>
              </details>
            ))}
          </div>
        )}
      </div>
      {steerEnabled && (
        <fieldset
          disabled={steerPending}
          className="flex min-w-0 items-center gap-1.5 rounded-md border border-border bg-muted/20 px-2.5 py-1.5"
        >
          <input
            type="text"
            value={steerInput}
            onChange={(e) => {
              const value = e.target.value;
              editSteer(value);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) void handleLiveSteer("queue");
            }}
            placeholder={t("cockpit.steerPrompt", { run: activeRunId })}
            className="min-w-0 flex-1 bg-transparent text-xs text-foreground placeholder:text-muted-foreground focus:outline-none"
          />
          <Button size="sm" variant="ghost" onClick={() => void handleLiveSteer("queue")}>
            {t("cockpit.queue")}
          </Button>
          <Button size="sm" variant="secondary" onClick={() => void handleLiveSteer("interrupt")}>
            {t("cockpit.interrupt")}
          </Button>
        </fieldset>
      )}
      {connected && !inspectingBotRun && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          {projects.length > 0 ? (
            <Select
              aria-label={t("cockpit.project")}
              className="min-w-0 max-w-full"
              size="sm"
              value={taskProject?.id ?? null}
              placeholder={t("cockpit.chooseProject")}
              options={projects.map((p) => ({
                value: p.id,
                label: p.name,
                description: p.rootPath,
              }))}
              onChange={setProjectId}
            />
          ) : (
            <button
              type="button"
              className="text-primary underline"
              onClick={() => setOnboardingDone(false)}
            >
              {t("cockpit.addProject")}
            </button>
          )}
          {(modelsFailed || models?.length === 0) && (
            <button
              type="button"
              className="text-primary underline"
              onClick={() => setSettingsOpen(true)}
            >
              {t(modelsFailed ? "cockpit.modelsError" : "cockpit.addKey")}
            </button>
          )}
        </div>
      )}
      {!inspectingBotRun && (
        <ChatComposer
          tray={false}
          tools={null}
          model={isTauriRuntime() && modelSelectionMode !== "auto" ? pinnedModel : undefined}
          onModelChange={(item) => setPinnedModel(item.id)}
          models={
            isTauriRuntime() ? (modelSelectionMode === "auto" ? [] : (models ?? [])) : undefined
          }
          sendDisabled={isTauriRuntime() && (!connected || !taskProject || !models?.length)}
          value={promptInput}
          onValueChange={ui.setPromptInput}
          placeholder={t("cockpit.prompt")}
          onSend={handleSendPrompt}
        />
      )}
    </div>
  );
}
