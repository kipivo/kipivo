import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { Avatar, Select } from "@kipivo/ui";
import { useState } from "react";
import { consolePaths } from "../console-paths";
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
  const { t } = useLocale();
  const [switchError, setSwitchError] = useState(false);
  const currentName =
    (workspaceId ? workspaces.find(({ id }) => id === workspaceId)?.name : undefined) ??
    t(m.consoleWorkspace);
  const workspaceInitial = Array.from(currentName)[0]?.toUpperCase() ?? "W";
  const showSelect = workspaceId ? workspaces.length > 1 : workspaces.length > 0;

  return (
    <>
      <div className={compact ? "grid place-items-center gap-1.5" : "flex items-center gap-1.5"}>
        {showSelect ? (
          <div className={compact ? "w-9" : "min-w-0 flex-1"}>
            <Select
              aria-label={t(m.consoleWorkspace)}
              title={currentName}
              placeholder={t(m.consoleWorkspace)}
              size="sm"
              className={
                compact
                  ? "max-w-9 gap-0 border-sidebar-border bg-sidebar-accent px-1.5"
                  : "border-sidebar-border bg-card font-semibold"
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
            className={`flex h-8 min-w-0 items-center gap-2 rounded-control border border-sidebar-border bg-card text-xs font-semibold text-card-foreground ${compact ? "w-9 justify-center px-0" : "flex-1 px-2"}`}
          >
            <Avatar
              aria-hidden
              className="size-5 rounded-sm bg-sidebar-accent text-[10px] text-sidebar-primary"
              fallback={workspaceInitial}
            />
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
        <p role="alert" className="text-xs text-destructive">
          {t(m.paletteNavigationFailed)}
        </p>
      )}
    </>
  );
}
