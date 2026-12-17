import { Tasks } from "../../mygo.gen";
import { bridgeOperation } from "../../lib/bridge-operation";

export const taskClient = {
  query: bridgeOperation(Tasks.query),
  invoke: bridgeOperation(Tasks.invoke),
  previewAttempt: Tasks.previewAttempt,
  submitAttempt: Tasks.submitAttempt,
  previewRestore: Tasks.previewRestore,
  restorePlan: Tasks.restorePlan,
};

export type SubmitTaskAttempt = (...args: Parameters<typeof Tasks.submitAttempt>) => Promise<void>;

export async function planVersion(conversationId: string, anchor: string, revision: number) {
  const [plan] = await taskClient.query("plans", {
    conversationId,
    versions: [{ anchor, revision }],
  });
  if (!plan) throw new Error("STALE_SELECTION: task.version_missing");
  return plan;
}
