import { openTerminal } from "./workspace-terminal";
import { useTranslations } from "@kipivo/i18n/desktop";
import { splitPane } from "@kipivo/features/cockpit";

import { useStore } from "zustand";
import type { CockpitStore } from "../../stores/cockpit-store";
import type { Project } from "@kipivo/protocol/domain";
import type { CockpitCommandContext } from "./use-run-commands";
export function useCockpitPanes({
  client,
  connected,
  setStatusBanner,
  taskProject,
  ui,
}: Pick<CockpitCommandContext, "client" | "connected" | "setStatusBanner"> & {
  taskProject?: Project;
  ui: CockpitStore;
}) {
  const t = useTranslations();
  const cockpit = useStore(ui.store, (s) => s.cockpit);
  const { setCockpit } = ui;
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
