import type { KipivoClient } from "@kipivo/client";
import { useStore } from "zustand";
import type { CockpitStore } from "../../stores/cockpit-store";
import { useMemo, useEffect } from "react";
import { composerModels } from "../../lib/task-target";

export function useCockpitModels({
  client,
  connected,
  settingsOpen,
  ui,
}: {
  client: KipivoClient;
  connected: boolean;
  settingsOpen: boolean;
  ui: CockpitStore;
}) {
  const profiles = useStore(ui.store, (s) => s.profiles);
  const modelsFailed = useStore(ui.store, (s) => s.modelsFailed);
  const models = useMemo(() => profiles && composerModels(profiles), [profiles]);
  const pinnedModel = useStore(ui.store, (s) => s.pinnedModel);
  const modelSelectionMode = useStore(ui.store, (s) => s.modelSelectionMode);
  const { setPinnedModel, setModelSelectionMode } = ui;
  useEffect(() => {
    if (models?.[0] && ui.store.getState().pinnedModel === undefined) setPinnedModel(models[0].id);
  }, [models, ui, setPinnedModel]);
  useEffect(() => {
    if (!connected || settingsOpen) return;
    let stale = false;
    ui.startModels();
    void client.rpc.providers
      .list()
      .then((profiles) => {
        if (!stale) ui.loadedModels(profiles);
      })
      .catch(() => {
        if (!stale) ui.failModels();
      });
    return () => {
      stale = true;
    };
  }, [client, connected, settingsOpen, ui]);

  return {
    profiles,
    models,
    modelsFailed,
    pinnedModel,
    setPinnedModel,
    modelSelectionMode,
    setModelSelectionMode,
  };
}
