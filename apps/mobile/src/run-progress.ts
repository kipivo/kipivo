import { runProgressChannel, runProgressData, type RpcOutput } from "@kipivo/protocol";
import {
  progressChannel,
  progressElapsed,
  progressQueued,
  progressReview,
  progressRunning,
} from "@kipivo/i18n/messages";
import * as Notifications from "expo-notifications";
import type { KipivoRpc } from "@kipivo/client";

const stateLabel: Record<string, typeof progressQueued> = {
  queued: progressQueued,
  dispatching: progressQueued,
  running: progressRunning,
  awaiting_review: progressReview,
};

export async function updateRunProgress(rpc: KipivoRpc, input: unknown, locale: "en" | "zh") {
  const data = runProgressData.safeParse(input);
  if (!data.success) return;
  const { runId, taskId } = data.data;
  const identifier = "kipivo-progress-" + runId;
  let run: RpcOutput["runs"]["get"];
  try {
    run = await rpc.runs.get({ runId });
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      ["UNAUTHORIZED", "FORBIDDEN", "NOT_FOUND"].includes(String(error.code))
    )
      await Notifications.dismissNotificationAsync(identifier);
    return;
  }
  if (run.taskId !== taskId) return;
  const label = stateLabel[run.status];
  if (!label) {
    await Notifications.dismissNotificationAsync(identifier);
    return;
  }
  const started = run.startedAt ?? run.createdAt;
  const elapsed = Math.max(0, Math.round((Date.now() - Date.parse(started)) / 1000));
  const duration = `${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, "0")}`;
  await Notifications.setNotificationChannelAsync(runProgressChannel, {
    name: progressChannel({}, { locale }),
    importance: Notifications.AndroidImportance.LOW,
  });
  await Notifications.scheduleNotificationAsync({
    identifier,
    content: {
      title: label({}, { locale }),
      body: `${progressElapsed({}, { locale })} ${duration}`,
      sticky: true,
      autoDismiss: false,
      data: {
        task_id: taskId,
        run_id: runId,
        workspace_id: data.data.workspaceId,
        ...(run.status === "awaiting_review" && { view: "diff" }),
      },
    },
    trigger: { channelId: runProgressChannel },
  });
}
