import { openTerminal } from "./workspace-terminal";
import { useTranslations } from "@kipivo/i18n/desktop";
import { createCockpitState, splitPane, type CockpitState } from "@kipivo/features/cockpit";

import { useState } from "react";
import type { Project } from "@kipivo/protocol/domain";
import type { CockpitCommandContext } from "./use-run-commands";
export function useCockpitPanes({
  client,
  connected,
  setStatusBanner,
  taskProject,
}: Pick<CockpitCommandContext, "client" | "connected" | "setStatusBanner"> & {
  taskProject?: Project;
}) {
  const t = useTranslations();
  const [cockpit, setCockpit] = useState<CockpitState>(() => {
    const base = createCockpitState([
      { id: "tab_chat", kind: "chat", resourceId: "run_active" },
      { id: "tab_pty", kind: "pty", resourceId: "pty_active" },
      { id: "tab_goals", kind: "goals", resourceId: "ws_goals" },
    ]);
    return splitPane(base, "pane_root", "horizontal", "pane_diff", {
      id: "tab_diff",
      kind: "diff",
      resourceId: "run_active",
    });
  });
  async function splitTerminal(pane: string, direction: "horizontal" | "vertical") {
    if (!taskProject || !connected) {
      setStatusBanner(t("cockpit.terminalUnavailable"));
      return;
    }
    try {
      const id = await openTerminal(client, taskProject);
      setCockpit((state) =>
        splitPane(state, pane, direction, "pane_" + id, {
          id: "tab_" + id,
          kind: "pty",
          title: "PTY " + id.slice(-4),
          resourceId: id,
        }),
      );
    } catch {
      setStatusBanner(t("cockpit.terminalError"));
    }
  }

  return { cockpit, setCockpit, splitTerminal };
}
