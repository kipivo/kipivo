import { createStore } from "zustand/vanilla";
import type { BotDestination } from "../lib/bot-types";

type Navigation = {
  deskOpen: boolean;
  selected?: { workspaceId: string; projectId?: string };
  destination?: BotDestination;
};

export function createNavigationStore() {
  const store = createStore<Navigation>()(() => ({ deskOpen: false }));
  return {
    store,
    selectWorkspace(workspaceId?: string, projectId?: string) {
      store.setState(
        { deskOpen: false, selected: workspaceId ? { workspaceId, projectId } : undefined },
        true,
      );
    },
    openDestination(destination: BotDestination) {
      store.setState({ deskOpen: false, destination }, true);
    },
    setDeskOpen(deskOpen: boolean) {
      store.setState({ deskOpen }, true);
    },
  };
}
