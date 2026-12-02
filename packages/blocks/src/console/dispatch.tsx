import { availableExecutorProfiles, availableRunFlows } from "@kipivo/protocol";
import { keys } from "@kipivo/client/react";
import { useLocale } from "@kipivo/i18n";
import { commandLoading, commandLoadFailed, commonTryAgain } from "@kipivo/i18n/messages";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { CommandBar, type DispatchInput, type DispatchProject } from "../command-bar";
import { Notice } from "../notice";

import { consolePaths } from "../console-paths";
import { useConsole } from "./context";
import { useInventory } from "./inventory";

export function Dispatch({
  workspaceId,
  only,
  initialPrompt,
  onDispatched,
  detached = false,
}: {
  workspaceId: string;
  only?: string;
  initialPrompt?: string;
  onDispatched?: () => void;
  detached?: boolean;
}) {
  const { client } = useConsole();
  const messages = { locale: useLocale().locale };
  const inventory = useInventory(workspaceId);
  const {
    navigation: { navigate },
  } = useConsole();
  const cache = useQueryClient();
  const projects: DispatchProject[] = inventory.projects
    .filter((project) => !only || only === project.id)
    .map((project) => {
      const bound = new Set(
        inventory.bindings
          .filter((binding) => binding.projectId === project.id)
          .map((binding) => binding.runnerId),
      );
      const capabilities = inventory.runners
        .filter(
          (runner) =>
            runner.online &&
            runner.kind === "local" &&
            bound.has(runner.id) &&
            (project.requiredLabels ?? []).every((label) => runner.labels?.includes(label)),
        )
        .map((runner) => runner.capabilities);
      const names = new Set(capabilities.flatMap((caps) => caps?.executors ?? []));
      return {
        id: project.id,
        name: project.name,
        executors: [...names].sort().map((name) => ({
          name,
          flowModes: availableRunFlows(capabilities, name),
          profiles: availableExecutorProfiles(capabilities, name),
        })),
      };
    });
  // Retain the created task if the run request fails, so submitting again does not duplicate it.
  const [draft, setDraft] = useState<{
    projectId: string;
    prompt: string;
    attachmentKey: string;
    labelsKey: string;
    taskId: string;
  }>();
  async function dispatch({
    projectId,
    executor,
    model,
    profile,
    flowMode,
    prompt,
    fileIds,
    requiredLabels,
  }: DispatchInput) {
    const attachmentKey = fileIds?.join(",") ?? "";
    const labelsKey = requiredLabels?.join(",") ?? "";
    let taskId =
      draft?.projectId === projectId &&
      draft.prompt === prompt &&
      draft.labelsKey === labelsKey &&
      draft.attachmentKey === attachmentKey
        ? draft.taskId
        : undefined;
    if (!taskId) {
      const title = Array.from(prompt.trim().split("\n", 1)[0] ?? "")
        .slice(0, 100)
        .join("");
      const task = await client.rpc.tasks.create({
        projectId,
        title,
        prompt,
        fileIds,
        requiredLabels,
      });
      taskId = task.id;
      setDraft({ projectId, prompt, attachmentKey, labelsKey, taskId });
      void cache.invalidateQueries({ queryKey: keys.tasks(workspaceId, projectId) });
    }
    await client.rpc.runs.create({ taskId, executor, model, profile, flowMode });
    setDraft(undefined);
    void cache.invalidateQueries({ queryKey: keys.runs(workspaceId, taskId) });
    if (!detached) await navigate(consolePaths.task(workspaceId, projectId, taskId));
    onDispatched?.();
  }
  if (inventory.error)
    return (
      <Notice retry={inventory.refresh} retryLabel={commonTryAgain({}, messages)}>
        {commandLoadFailed({}, messages)}
      </Notice>
    );
  if (inventory.pending) return <Notice>{commandLoading({}, messages)}</Notice>;
  return (
    <CommandBar
      projects={projects}
      initialPrompt={initialPrompt}
      onDispatch={dispatch}
      createPromptLink={client.rpc.projects.createPromptLink}
      embedded={!!onDispatched}
      fileTarget={{ files: client.files, workspaceId }}
    />
  );
}
