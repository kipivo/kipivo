import { availableExecutorProfiles, availableRunFlows } from "@kipivo/protocol";
import { keys } from "@kipivo/client/react";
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
  onDispatched,
}: {
  workspaceId: string;
  only?: string;
  onDispatched?: () => void;
}) {
  const { client } = useConsole();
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
        .filter((runner) => runner.online && runner.kind === "local" && bound.has(runner.id))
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
  }: DispatchInput) {
    const attachmentKey = fileIds?.join(",") ?? "";
    let taskId =
      draft?.projectId === projectId &&
      draft.prompt === prompt &&
      draft.attachmentKey === attachmentKey
        ? draft.taskId
        : undefined;
    if (!taskId) {
      const title = Array.from(prompt.trim().split("\n", 1)[0] ?? "")
        .slice(0, 100)
        .join("");
      const task = await client.rpc.tasks.create({ projectId, title, prompt, fileIds });
      taskId = task.id;
      setDraft({ projectId, prompt, attachmentKey, taskId });
      void cache.invalidateQueries({ queryKey: keys.tasks(workspaceId, projectId) });
    }
    await client.rpc.runs.create({ taskId, executor, model, profile, flowMode });
    setDraft(undefined);
    void cache.invalidateQueries({ queryKey: keys.runs(workspaceId, taskId) });
    await navigate(consolePaths.task(workspaceId, projectId, taskId));
    onDispatched?.();
  }
  if (inventory.error)
    return <Notice retry={inventory.refresh}>Could not load dispatch options.</Notice>;
  if (inventory.pending) return <Notice>Loading dispatch options…</Notice>;
  return (
    <CommandBar
      projects={projects}
      onDispatch={dispatch}
      embedded={!!onDispatched}
      fileTarget={{ files: client.files, workspaceId }}
    />
  );
}
