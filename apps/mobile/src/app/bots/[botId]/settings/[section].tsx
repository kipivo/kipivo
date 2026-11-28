import { id } from "@kipivo/protocol";
import { useLocalSearchParams } from "expo-router";
import { BotSettings, isSettingsSection } from "../../../../bots/settings/screen";
import { LoadError, Screen } from "../../../../ui";

export default function SettingsSectionRoute() {
  const { botId: rawBotId, section } = useLocalSearchParams();
  const botId = id.safeParse(rawBotId);
  return botId.success && isSettingsSection(section) ? (
    <BotSettings botId={botId.data} section={section} />
  ) : (
    <Screen>
      <LoadError />
    </Screen>
  );
}
