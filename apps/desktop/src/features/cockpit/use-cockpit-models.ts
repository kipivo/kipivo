import type { KipivoClient } from "@kipivo/client";
import type { ModelSelectionMode } from "@kipivo/protocol/domain";
import { useState, useMemo, useEffect } from "react";
import { composerModels } from "../../lib/task-target";

export function useCockpitModels(client: KipivoClient, connected: boolean, settingsOpen: boolean) {
  const [profiles, setProfiles] = useState<Awaited<
    ReturnType<KipivoClient["rpc"]["providers"]["list"]>
  > | null>(null);
  const models = useMemo(() => profiles && composerModels(profiles), [profiles]);
  const [modelsFailed, setModelsFailed] = useState(false);
  const [pinnedModel, setPinnedModel] = useState<string>();
  useEffect(() => {
    if (models?.length) setPinnedModel((current) => current ?? models[0]?.id);
  }, [models]);
  const [modelSelectionMode, setModelSelectionMode] = useState<ModelSelectionMode>("pinned");
  useEffect(() => {
    if (!connected || settingsOpen) return;
    let stale = false;
    setModelsFailed(false);
    setProfiles(null);
    void client.rpc.providers
      .list()
      .then((profiles) => {
        if (!stale) setProfiles(profiles);
      })
      .catch(() => {
        if (!stale) setModelsFailed(true);
      });
    return () => {
      stale = true;
    };
  }, [client, connected, settingsOpen]);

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
