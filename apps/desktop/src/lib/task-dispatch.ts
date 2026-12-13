import type { KipivoClient } from "@kipivo/client";
import type { ModelSelectionMode } from "@kipivo/protocol/domain";

type Target = {
  workspaceId: string;
  projectId: string;
  prompt: string;
  modelSelectionMode: ModelSelectionMode;
  modelProfile?: string;
};
const id = () => "cmd_" + crypto.randomUUID();

// One outstanding draft per composer. An unknown transport outcome must replay
// the same command receipt. A definitive rejection permits a fresh attempt.
export function createTaskDispatcher(client: Pick<KipivoClient, "sendCommand">) {
  let current: { key: string; create: string; start: string; taskId?: string } | undefined;
  return async function dispatch({ workspaceId, projectId, prompt, ...model }: Target) {
    const key = JSON.stringify([
      workspaceId,
      projectId,
      prompt,
      model.modelSelectionMode,
      model.modelProfile,
    ]);
    if (current?.key !== key) current = { key, create: id(), start: id() };
    const attempt = current;
    if (!attempt.taskId) {
      const task = await client.sendCommand({
        workspaceId,
        commandId: attempt.create,
        body: { type: "task.create", projectId, prompt, ...model },
      });
      if (!task.ok) {
        attempt.create = id();
        return task;
      }
      if (typeof task.data.taskId !== "string" || !task.data.taskId)
        throw Error("Invalid task receipt");
      attempt.taskId = task.data.taskId;
    }
    const result = await client.sendCommand({
      workspaceId,
      commandId: attempt.start,
      body: { type: "run.start", taskId: attempt.taskId, ...model },
    });
    if (!result.ok) attempt.start = id();
    else if (current === attempt) current = undefined;
    return result;
  };
}
