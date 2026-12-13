export type ChatModel = {
  name: string;
  modelId: string;
  modelRevision: string;
  origin: string;
};

// The revision identifies a configured destination, including its profile name.
// A stale selection must never silently move the conversation to another provider.
export function chatTarget(models: ChatModel[], primary: string, selection: string) {
  const autoRoute = selection === "auto";
  const manual = !!selection && !autoRoute;
  const model = models.find((m) => (manual ? m.modelRevision === selection : m.name === primary));
  return {
    model,
    stale: manual && !model,
    input:
      manual && model
        ? { modelProfile: model.name, modelRevision: model.modelRevision }
        : autoRoute
          ? { autoRoute: true }
          : {},
  };
}
