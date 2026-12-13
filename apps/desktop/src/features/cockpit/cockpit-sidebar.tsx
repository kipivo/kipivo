import { splitPane } from "@kipivo/features/cockpit";

import { Button } from "@kipivo/ui/web";
import type { LocalCockpitState } from "./use-local-cockpit";

export function CockpitSidebar({
  t,
  workspaces,
  activeWorkspaceId,
  selectWorkspace,
  runs,
  activeRunId,
  setPanel,
  setBotsOpen,
  setActiveRunId,
  inspectingBotRun,
  setCockpit,
  splitTerminal,
  cockpit,
}: NonNullable<LocalCockpitState["sidebar"]>) {
  return (
    <aside className="flex w-56 shrink-0 flex-col gap-2 overflow-auto rounded-lg border border-border bg-card p-3">
      <div className="flex items-center justify-between">
        <strong className="text-xs text-muted-foreground">{t("desktop.projects")}</strong>
        <Button variant="ghost" size="sm" aria-haspopup="dialog" onClick={() => setPanel("setup")}>
          {t("cockpit.setup")}
        </Button>
      </div>
      {workspaces.length === 0 ? (
        <span className="text-xs text-muted-foreground">{t("cockpit.noWorkspace")}</span>
      ) : (
        workspaces.map((ws) => (
          <Button
            key={ws.id}
            size="sm"
            variant={ws.id === activeWorkspaceId ? "secondary" : "ghost"}
            className="h-8 justify-start"
            aria-pressed={ws.id === activeWorkspaceId}
            onClick={() => {
              if (ws.id !== activeWorkspaceId) selectWorkspace(ws.id);
            }}
          >
            {ws.name}
          </Button>
        ))
      )}

      {runs.length > 0 && (
        <div className="mt-3 border-t border-border pt-2">
          <span className="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
            {t("cockpit.runs", { count: runs.length })}
          </span>
          <div className="mt-1.5 flex flex-col gap-1">
            {runs
              .slice(-8)
              .reverse()
              .map((r) => (
                <Button
                  key={r.id}
                  size="sm"
                  variant={r.id === activeRunId ? "secondary" : "ghost"}
                  aria-pressed={r.id === activeRunId}
                  className="h-8 justify-start text-xs [&_[data-slot=button-label]]:flex [&_[data-slot=button-label]]:w-full [&_[data-slot=button-label]]:justify-between"
                  onClick={() => {
                    setBotsOpen(false);
                    setActiveRunId(r.id);
                  }}
                >
                  <span className="truncate font-mono">{r.id.slice(0, 12)}</span>
                  <span className="opacity-75">{t(`status.${r.status}`)}</span>
                </Button>
              ))}
          </div>
        </div>
      )}

      <div hidden={inspectingBotRun} className="mt-3 border-t border-border pt-2">
        <span className="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
          {t("cockpit.quick")}
        </span>
        <div className="mt-1.5 flex flex-col gap-1">
          <Button
            size="sm"
            variant="ghost"
            className="justify-start"
            onClick={() =>
              setCockpit((s) =>
                splitPane(s, s.focusedPaneId, "vertical", `pane_cp_${Date.now()}`, {
                  id: `tab_cp_${Date.now()}`,
                  kind: "checkpoints",
                  resourceId: activeRunId,
                }),
              )
            }
          >
            {t("cockpit.checkpoints")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="justify-start"
            onClick={() => void splitTerminal(cockpit.focusedPaneId, "vertical")}
          >
            {t("cockpit.splitPty")}
          </Button>
        </div>
      </div>
    </aside>
  );
}
