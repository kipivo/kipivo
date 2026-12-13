import { useStore } from "zustand";
import { isTauriRuntime } from "../../adapters/desktop-session";

import { Badge, Button, ChatComposer, Input, Select } from "@kipivo/ui/web";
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
  setPanel,
  ui,
}: NonNullable<LocalCockpitState["runChat"]>) {
  const promptInput = useStore(ui.store, (s) => s.promptInput);
  const activeMessages = useStore(stream, (s) => s.messagesByRun[activeRunId]) ?? [
    t("cockpit.ready"),
  ];
  const activeToolCards = useStore(stream, (s) => s.toolCardsByRun[activeRunId]) ?? [];
  return (
    <div className="flex h-full flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-panel border border-border bg-muted/30 px-3 py-2 text-xs">
        <div className="flex items-center gap-2">
          <span className="font-mono font-medium text-foreground">{activeRunId}</span>
          {activeRun?.resolvedModelId && (
            <Badge tone="info" size="sm">
              {activeRun.resolvedProvider ?? "model"}/{activeRun.resolvedModelId}
            </Badge>
          )}
          {activeRun && (
            <Badge tone="neutral" size="sm">
              {t(`status.${activeRun.status}`)}
            </Badge>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <span className="text-[11px] text-muted-foreground">{t("cockpit.modelMode")}</span>
          <div className="flex items-center gap-0.5 rounded-lg bg-muted/75 p-0.5">
            {(["pinned", "fallback", "auto"] as const).map((m) => (
              <Button
                key={m}
                size="sm"
                variant="ghost"
                className={
                  modelSelectionMode === m
                    ? "h-6 bg-card px-2 text-foreground shadow-xs"
                    : "h-6 px-2 text-muted-foreground hover:text-foreground"
                }
                onClick={() => setModelSelectionMode(m)}
              >
                {t(`cockpit.${m}`)}
              </Button>
            ))}
          </div>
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
      <div className="flex flex-1 flex-col gap-2.5 overflow-auto text-sm text-foreground">
        {activeMessages.map((line, i) => (
          <div
            key={i}
            className="rounded-panel border border-border bg-background/75 px-3.5 py-2.5 leading-relaxed text-muted-foreground"
          >
            {line}
          </div>
        ))}
        {activeRun?.summary && (
          <div className="rounded-panel border border-border bg-card px-3.5 py-2.5 text-foreground">
            {activeRun.summary}
          </div>
        )}
        {activeToolCards.length > 0 && (
          <div className="space-y-1.5 pt-1">
            {activeToolCards.map((card) => (
              <details
                key={card.id}
                className="rounded-control border border-border bg-card px-3 py-2 text-xs shadow-xs"
              >
                <summary className="flex cursor-pointer items-center justify-between font-mono">
                  <span>
                    {t("cockpit.tool")} {card.toolName}
                  </span>
                  <Badge
                    size="sm"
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
                <code className="mt-2 block break-all rounded-sm bg-muted px-2 py-1.5 font-mono text-[11px] text-muted-foreground">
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
          className="flex min-w-0 items-center gap-1.5 rounded-panel border border-border bg-muted/25 p-1.5"
        >
          <Input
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
            className="h-8 min-w-0 flex-1 border-transparent bg-transparent py-1 text-xs focus:border-ring"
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
              onClick={() => setPanel("setup")}
            >
              {t("cockpit.addProject")}
            </button>
          )}
          {(modelsFailed || models?.length === 0) && (
            <button
              type="button"
              className="text-primary underline"
              onClick={() => setPanel("models")}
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
