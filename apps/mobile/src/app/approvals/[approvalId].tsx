import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { id } from "@kipivo/protocol";
import { Stack, useLocalSearchParams } from "expo-router";
import { BotApprovalCard } from "../../bots/approval-card";
import { LoadError, Screen } from "../../ui";

export default function ApprovalRoute() {
  const params = useLocalSearchParams();
  const approvalId = id.safeParse(params.approvalId);
  const { t } = useLocale();
  return (
    <Screen>
      <Stack.Screen options={{ title: t(m.activityPendingApprovals) }} />
      {approvalId.success ? (
        <BotApprovalCard approvalId={approvalId.data} focused />
      ) : (
        <LoadError />
      )}
    </Screen>
  );
}
