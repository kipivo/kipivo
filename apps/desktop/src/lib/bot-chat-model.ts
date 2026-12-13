export type ChatModel = {
  name: string;
  modelId: string;
  modelRevision: string;
  origin: string;
};

export function modelLabel({ name, modelId }: Pick<ChatModel, "name" | "modelId">) {
  return name === modelId ? name : `${name} · ${modelId}`;
}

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

type ComparisonTurn = Pick<
  import("@kipivo/protocol/domain").BotHistoryEntry,
  | "threadId"
  | "question"
  | "projectIds"
  | "search"
  | "smartSearch"
  | "answeredBy"
  | "attachmentDigest"
  | "initiatedBy"
>;

// Compare existing replies only. Matching text alone is insufficient if the
// scope, search or attachments changed between questions.
export function canCompare(a: ComparisonTurn | undefined, b: ComparisonTurn) {
  return (
    !!a &&
    !!a.answeredBy &&
    !!b.answeredBy &&
    a.answeredBy !== b.answeredBy &&
    a.threadId === b.threadId &&
    a.question === b.question &&
    !a.attachmentDigest &&
    !b.attachmentDigest &&
    !a.initiatedBy &&
    !b.initiatedBy &&
    a.search === b.search &&
    !!a.smartSearch === !!b.smartSearch &&
    !!a.projectIds &&
    !!b.projectIds &&
    a.projectIds.length === b.projectIds.length &&
    a.projectIds.every((id, i) => id === b.projectIds?.[i])
  );
}
