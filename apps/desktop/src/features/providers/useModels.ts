import { useState, useEffect, useMemo } from "react";
import { isMyGo } from "mygo-runtime";
import { readOnMount } from "../../lib/read-on-mount";
import {
  Providers,
  type BotView,
  type ComposerCapabilities,
  type ProviderView,
  type IntentModel,
} from "../../mygo.gen";
import { readRunCapabilities } from "../chat/run-capabilities";
import { localZone } from "../schedules/schedule";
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

export function useModels(bot: BotView | undefined, workspaceId: string) {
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
  const [resolved, setResolved] = useState<{ selection: object; value: ComposerCapabilities }>();
  const ref = bot?.defaultModelRef || appRef;
  const split = ref.indexOf(":");
  const selectedProviderId =
    choice?.provider ?? (split > 0 ? ref.slice(0, split) : DEFAULT_PROVIDER_ID);
  const modelId = choice?.model ?? (split > 0 ? ref.slice(split + 1) : DEFAULT_MODEL_ID);
  const effectiveModel =
    selectedProviderId === DEFAULT_PROVIDER_ID ? DEFAULT_MODEL_ID : modelId.trim();
  const provider = providers.find((p) => p.id === selectedProviderId);
  // Bot permission and partnership updates replace the view even when the
  // model ID is unchanged. Drop the old run capabilities on that same render.
  const selection = useMemo(
    () => ({ workspaceId, bot, provider, effectiveModel, catalogRevision }),
    [workspaceId, bot, provider, effectiveModel, catalogRevision],
  );
  const currentModel =
    provider &&
    resolved?.value.model.providerId === provider.id &&
    resolved.value.model.modelId === effectiveModel
      ? resolved.value.model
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
    const { bot, provider, effectiveModel } = selection;
    if (!isMyGo() || !bot || !provider || !effectiveModel) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(() => {
      readRunCapabilities(
        {
          botId: bot.id,
          providerId: provider.id,
          modelId: effectiveModel,
          scheduleTimezone: localZone(),
        },
        signal,
      ).then(
        (value) => {
          if (!signal.aborted) setResolved({ selection, value });
        },
        () => {
          if (!signal.aborted) setResolved(undefined);
        },
      );
    }, 150);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [selection]);

  return {
    providers,
    setProviders,
    selectedProviderId,
    setSelectedProviderId,
    modelId,
    setModelId,
    currentModel,
    runCapabilities: resolved?.selection === selection ? resolved.value.capabilities : undefined,
    onCatalogChange: () => setCatalogRevision((n) => n + 1),
    onDefault,
    router,
    saveRouter,
    effectiveModel,
    reset: () => setChoice(null),
  };
}
