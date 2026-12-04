import { id } from "@kipivo/protocol";
import { useLocalSearchParams } from "expo-router";
import { RunDetails } from "../../features/runs/run-detail";
import { LoadError, Screen } from "../../ui";

export default function Run() {
  const params = useLocalSearchParams();
  const runId = id.safeParse(params.runId);
  const taskId = id.safeParse(params.taskId);
  return runId.success ? (
    <RunDetails
      key={runId.data}
      runId={runId.data}
      taskId={taskId.data}
      focusDiff={params.view === "diff"}
    />
  ) : (
    <Screen>
      <LoadError />
    </Screen>
  );
}
