import { id } from "@kipivo/protocol";
import { Stack, useLocalSearchParams } from "expo-router";
import { BotApprovalCard } from "../../bots/approval-card";
import { LoadError, Screen, useCopy } from "../../ui";

export default function ApprovalRoute() {
  const params = useLocalSearchParams();
  const approvalId = id.safeParse(params.approvalId);
  const t = useCopy();
  return (
    <Screen>
      <Stack.Screen options={{ title: t("activity.pendingApprovals") }} />
      {approvalId.success ? (
        <BotApprovalCard approvalId={approvalId.data} focused />
      ) : (
        <LoadError />
      )}
    </Screen>
  );
}
