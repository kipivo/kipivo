import { openOrFocusPane } from "@kipivo/features/cockpit";
import { Badge, Button, Separator } from "@kipivo/ui/web";
import type { LocalCockpitState } from "./use-local-cockpit";

function runStatusTone(status: string): "success" | "warning" | "danger" | "info" | "neutral" {
  if (status === "succeeded" || status === "merged") return "success";
  if (status === "failed" || status === "interrupted") return "danger";
  if (status === "awaiting_approval") return "warning";
  if (status === "running" || status === "queued" || status === "dispatching") return "info";
  return "neutral";
}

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
  resetCockpit,
  setCockpit,
  splitTerminal,
  cockpit,
}: NonNullable<LocalCockpitState["sidebar"]>) {
  return (
    <aside className="flex w-60 shrink-0 flex-col gap-2 overflow-auto rounded-panel border border-sidebar-border bg-sidebar p-3">
      <div className="flex items-center justify-between gap-2 px-1">
        <strong className="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
          {t("desktop.projects")}
        </strong>
        <Button variant="ghost" size="sm" aria-haspopup="dialog" onClick={() => setPanel("setup")}>
          {t("cockpit.setup")}
        </Button>
      </div>
      {workspaces.length === 0 ? (
        <span className="px-1 text-xs text-muted-foreground">{t("cockpit.noWorkspace")}</span>
      ) : (
        <div className="flex flex-col gap-1">
          {workspaces.map((ws) => {
            const active = ws.id === activeWorkspaceId;
            return (
              <Button
                key={ws.id}
                size="sm"
                variant={active ? "secondary" : "ghost"}
                className={`h-8 justify-start gap-2 ${active ? "bg-sidebar-accent text-sidebar-accent-foreground font-medium" : "text-sidebar-foreground"}`}
                aria-pressed={active}
                onClick={() => {
                  if (!active) selectWorkspace(ws.id);
                }}
              >
                <span
                  aria-hidden="true"
                  className={`size-1.5 shrink-0 rounded-full ${active ? "bg-sidebar-primary" : "bg-muted-foreground/40"}`}
                />
                <span className="truncate">{ws.name}</span>
              </Button>
            );
          })}
        </div>
      )}

      {runs.length > 0 && (
        <>
          <Separator className="my-1" />
          <div className="space-y-1.5">
            <span className="block px-1 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
              {t("cockpit.runs", { count: runs.length })}
            </span>
            <div className="flex flex-col gap-1">
              {runs
                .slice(-8)
                .reverse()
                .map((r) => {
                  const active = r.id === activeRunId;
                  return (
                    <Button
                      key={r.id}
                      size="sm"
                      variant={active ? "secondary" : "ghost"}
                      aria-pressed={active}
                      className={`h-8 justify-start text-xs [&_[data-slot=button-label]]:flex [&_[data-slot=button-label]]:w-full [&_[data-slot=button-label]]:items-center [&_[data-slot=button-label]]:justify-between [&_[data-slot=button-label]]:gap-1.5 ${
                        active ? "bg-sidebar-accent text-sidebar-accent-foreground" : ""
                      }`}
                      onClick={() => {
                        setBotsOpen(false);
                        setActiveRunId(r.id);
                      }}
                    >
                      <span className="truncate font-mono">{r.id.slice(0, 12)}</span>
                      <Badge tone={runStatusTone(r.status)} size="sm">
                        {t(`status.${r.status}`)}
                      </Badge>
                    </Button>
                  );
                })}
            </div>
          </div>
        </>
      )}

      <div
        hidden={inspectingBotRun}
        className="mt-auto space-y-1.5 border-t border-sidebar-border pt-3"
      >
        <span className="block px-1 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
          {t("cockpit.quick")}
        </span>
        <div className="flex flex-col gap-1">
          <Button
            size="sm"
            variant="ghost"
            className="h-8 justify-start text-xs text-muted-foreground hover:text-foreground"
            onClick={() =>
              setCockpit((s) =>
                openOrFocusPane(s, {
                  id: `tab_chat_${Date.now()}`,
                  kind: "chat",
                  resourceId: activeRunId || "run_active",
                }),
              )
            }
          >
            {t("cockpit.openPane", { pane: t("panes.chat") })}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="h-8 justify-start text-xs text-muted-foreground hover:text-foreground"
            onClick={() =>
              setCockpit((s) =>
                openOrFocusPane(s, {
                  id: `tab_diff_${Date.now()}`,
                  kind: "diff",
                  resourceId: activeRunId || "run_active",
                }),
              )
            }
          >
            {t("cockpit.openPane", { pane: t("panes.diff") })}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="h-8 justify-start text-xs text-muted-foreground hover:text-foreground"
            onClick={() =>
              setCockpit((s) =>
                openOrFocusPane(s, {
                  id: `tab_goals_${Date.now()}`,
                  kind: "goals",
                  resourceId: "ws_goals",
                }),
              )
            }
          >
            {t("cockpit.openPane", { pane: t("panes.goalTab") })}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="h-8 justify-start text-xs text-muted-foreground hover:text-foreground"
            onClick={() =>
              setCockpit((s) =>
                openOrFocusPane(
                  s,
                  {
                    id: `tab_cp_${Date.now()}`,
                    kind: "checkpoints",
                    resourceId: activeRunId,
                  },
                  "vertical",
                ),
              )
            }
          >
            {t("cockpit.checkpoints")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="h-8 justify-start text-xs text-muted-foreground hover:text-foreground"
            onClick={() => void splitTerminal(cockpit.focusedPaneId, "vertical")}
          >
            {t("cockpit.splitPty")}
          </Button>
          <Separator className="my-1" />
          <Button
            size="sm"
            variant="ghost"
            className="h-8 justify-start text-xs text-muted-foreground hover:text-foreground"
            onClick={resetCockpit}
          >
            {t("cockpit.resetLayout")}
          </Button>
        </div>
      </div>
    </aside>
  );
}
