import type { ModelSelectionMode, Project, Run } from "@kipivo/protocol/domain";

type Profile = {
  name: string;
  modelId: string;
  modelRevision?: string;
  provider: string;
  hasApiKey: boolean;
};

export function composerModels(profiles: readonly Profile[]) {
  return profiles
    .filter((profile) => profile.hasApiKey)
    .map(({ name, provider, modelId, modelRevision }) => ({
      id: modelRevision ?? name,
      name,
      description: `${provider} · ${modelId}`,
    }));
}

export function resolveProject(
  projects: readonly Project[],
  workspaceId: string | null,
  projectId: string | undefined,
) {
  const project = projectId
    ? projects.find((p) => p.id === projectId)
    : projects.length === 1
      ? projects[0]
      : undefined;
  return project?.workspaceId === workspaceId ? project : undefined;
}

export function resolveModel(
  mode: ModelSelectionMode,
  model: string,
  models: readonly { id: string; name?: string }[],
) {
  if (!models.length) return null;
  if (mode === "auto") return { modelSelectionMode: mode };
  const target = models.find(({ id }) => id === model);
  if (!target) return null;
  return { modelSelectionMode: mode, modelProfile: target.name ?? model };
}

export function canSteerRun(run: Run | undefined) {
  return (
    run?.harnessState === "running" &&
    (run.status === "running" || run.status === "awaiting_approval")
  );
}
