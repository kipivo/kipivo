import { id } from "@kipivo/protocol";
import { useLocalSearchParams } from "expo-router";
import { BotSettings } from "../../../../bots/settings/screen";
import { LoadError, Screen } from "../../../../ui";

export default function BotSettingsRoute() {
  const botId = id.safeParse(useLocalSearchParams().botId);
  return botId.success ? (
    <BotSettings botId={botId.data} />
  ) : (
    <Screen>
      <LoadError />
    </Screen>
  );
}
