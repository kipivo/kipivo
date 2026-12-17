import { useState, useEffect } from "react";
import { readOnMount } from "../../lib/read-on-mount";
import { Providers, type ProviderView, type ModelSpec, type IntentModel } from "../../mygo.gen";
const DEFAULT_PROVIDER_ID = "fixture";
const DEFAULT_MODEL_ID = "fixture-text";

function readDefault(defaultKey: string) {
  try {
    return localStorage.getItem(defaultKey) ?? "";
  } catch {
    return "";
  }
}

function readRouter(key: string): IntentModel | undefined {
  const ref = readDefault(key);
  const colon = ref.indexOf(":");
  if (colon <= 0 || colon === ref.length - 1) return;
  return { providerId: ref.slice(0, colon), modelId: ref.slice(colon + 1) };
}

export function useModels(botRef: string, workspaceId: string) {
  const defaultKey = "com.kipivo.desktop.default-model." + workspaceId;
  const [providers, setProviders] = useState<ProviderView[]>([
    {
      id: DEFAULT_PROVIDER_ID,
      displayName: "Local Fixture（离线演示）",
      endpoint: "local://fixture",
      hasCredential: true,
      builtIn: true,
    },
  ]);

  const routerKey = "com.kipivo.desktop.intent-model." + workspaceId;
  const [router, setRouter] = useState(() => readRouter(routerKey));
  function saveRouter(model?: IntentModel) {
    if (model) localStorage.setItem(routerKey, model.providerId + ":" + model.modelId);
    else localStorage.removeItem(routerKey);
    setRouter(model);
  }
  const [appRef, setAppRef] = useState(() => readDefault(defaultKey));
  const [choice, setChoice] = useState<{ provider: string; model: string } | null>(null);
  const [catalogRevision, setCatalogRevision] = useState(0);
  const [resolvedModel, setResolvedModel] = useState<ModelSpec | null>(null);
  const ref = botRef || appRef;
  const split = ref.indexOf(":");
  const selectedProviderId =
    choice?.provider ?? (split > 0 ? ref.slice(0, split) : DEFAULT_PROVIDER_ID);
  const modelId = choice?.model ?? (split > 0 ? ref.slice(split + 1) : DEFAULT_MODEL_ID);
  const effectiveModel =
    selectedProviderId === DEFAULT_PROVIDER_ID ? DEFAULT_MODEL_ID : modelId.trim();
  const currentModel =
    resolvedModel?.providerId === selectedProviderId && resolvedModel.modelId === effectiveModel
      ? resolvedModel
      : null;
  function setSelectedProviderId(provider: string) {
    setChoice({ provider, model: modelId });
  }
  function setModelId(model: string) {
    setChoice((prev) => ({ provider: prev?.provider ?? selectedProviderId, model }));
  }
  function onDefault() {
    const next = selectedProviderId + ":" + effectiveModel;
    localStorage.setItem(defaultKey, next);
    setAppRef(next);
  }
  // Keep the built-in fixture when saved credentials are temporarily unavailable.
  useEffect(
    () =>
      readOnMount(
        () => Providers.listProviders(),
        (list) => {
          if (list?.length) setProviders(list);
        },
      ),
    [],
  );

  useEffect(() => {
    let active = true;
    if (!effectiveModel) return;
    const timer = window.setTimeout(() => {
      Providers.resolveModelCapabilities(selectedProviderId, effectiveModel).then(
        (spec) => {
          if (active) setResolvedModel(spec);
        },
        () => {
          if (active) setResolvedModel(null);
        },
      );
    }, 150);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [effectiveModel, selectedProviderId, catalogRevision]);

  return {
    providers,
    setProviders,
    selectedProviderId,
    setSelectedProviderId,
    modelId,
    setModelId,
    currentModel,
    setResolvedModel,
    onCatalogChange: () => setCatalogRevision((n) => n + 1),
    onDefault,
    router,
    saveRouter,
    effectiveModel,
    reset: () => setChoice(null),
  };
}
