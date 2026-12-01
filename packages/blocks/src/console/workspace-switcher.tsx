import { Select } from "@kipivo/ui";
import { useState } from "react";
import { consolePaths } from "../console-paths";
import { useMessages } from "../shared";
import { useConsole } from "./context";
import { CreateWorkspace } from "./workspace-create";

export function WorkspaceSwitcher({
  workspaceId,
  workspaces,
  compact = false,
  close,
}: {
  workspaceId?: string;
  workspaces: readonly { id: string; name: string }[];
  compact?: boolean;
  close?: () => void;
}) {
  const {
    navigation: { navigate },
  } = useConsole();
  const { t } = useMessages();
  const [switchError, setSwitchError] = useState(false);
  const currentName =
    (workspaceId ? workspaces.find(({ id }) => id === workspaceId)?.name : undefined) ??
    t("console.workspace");
  const workspaceInitial = Array.from(currentName)[0]?.toUpperCase() ?? "W";
  const showSelect = workspaceId ? workspaces.length > 1 : workspaces.length > 0;

  return (
    <>
      <div className={compact ? "grid place-items-center gap-1.5" : "flex items-center gap-1.5"}>
        {showSelect ? (
          <div className={compact ? "w-9" : "min-w-0 flex-1"}>
            <Select
              aria-label={t("console.workspace")}
              title={currentName}
              placeholder={t("console.workspace")}
              size="sm"
              className={
                compact
                  ? "max-w-9 gap-0 bg-panel px-1.5 shadow-xs"
                  : "bg-panel font-medium shadow-xs"
              }
              value={workspaceId ?? null}
              items={workspaces.map(({ id, name }) => ({ value: id, label: name }))}
              onValueChange={(id) => {
                setSwitchError(false);
                void navigate(consolePaths.workspace(id)).then(
                  () => close?.(),
                  () => setSwitchError(true),
                );
              }}
            />
          </div>
        ) : (
          <div
            title={currentName}
            className={`flex h-8 min-w-0 items-center gap-2 rounded-control border border-line bg-panel text-xs font-medium text-ink shadow-xs ${compact ? "w-9 justify-center px-0" : "flex-1 px-2"}`}
          >
            <span
              aria-hidden
              className="grid size-4.5 shrink-0 place-items-center rounded-[5px] bg-raised text-[10px] font-semibold text-muted-foreground"
            >
              {workspaceInitial}
            </span>
            {compact ? (
              <span className="sr-only">{currentName}</span>
            ) : (
              <span className="truncate">{currentName}</span>
            )}
          </div>
        )}
        <CreateWorkspace compact={compact} iconOnly close={close} />
      </div>
      {switchError && (
        <p role="alert" className="text-xs text-danger">
          {t("palette.navigationFailed")}
        </p>
      )}
    </>
  );
}
