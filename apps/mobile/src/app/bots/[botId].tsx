import { id } from "@kipivo/protocol";
import { useLocalSearchParams } from "expo-router";
import { BotConversation } from "../../bots/conversation";
import { LoadError, Screen } from "../../ui";

export default function BotRoute() {
  const params = useLocalSearchParams();
  const botId = id.safeParse(params.botId);
  const approvalId = id.safeParse(params.approvalId);
  if (!botId.success || (params.approvalId && !approvalId.success)) {
    return (
      <Screen>
        <LoadError />
      </Screen>
    );
  }
  return <BotConversation key={botId.data} botId={botId.data} approvalId={approvalId.data} />;
}
