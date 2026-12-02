import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import MaterialIcons from "@expo/vector-icons/MaterialIcons";
import { NativeTabs } from "expo-router/native-tabs";
import { DeviceFilterProvider } from "../../device-picker";
import { useTheme } from "../../theme";

export const unstable_settings = { initialRouteName: "tasks" };

export default function TabsLayout() {
  const { t } = useLocale();
  const theme = useTheme();
  return (
    <DeviceFilterProvider>
      <NativeTabs
        backgroundColor={theme.panel}
        tintColor={theme.accent}
        labelVisibilityMode="labeled"
        disableTransparentOnScrollEdge
        backBehavior="initialRoute"
      >
        <NativeTabs.Trigger name="tasks">
          <NativeTabs.Trigger.Label>{t(m.mobileTasks)}</NativeTabs.Trigger.Label>
          <NativeTabs.Trigger.Icon
            sf="checklist"
            src={<NativeTabs.Trigger.VectorIcon family={MaterialIcons} name="checklist" />}
          />
        </NativeTabs.Trigger>
        <NativeTabs.Trigger name="routines">
          <NativeTabs.Trigger.Label>{t(m.mobileRoutines)}</NativeTabs.Trigger.Label>
          <NativeTabs.Trigger.Icon
            sf="clock"
            src={<NativeTabs.Trigger.VectorIcon family={MaterialIcons} name="schedule" />}
          />
        </NativeTabs.Trigger>
        <NativeTabs.Trigger name="discover">
          <NativeTabs.Trigger.Label>{t(m.mobileDiscover)}</NativeTabs.Trigger.Label>
          <NativeTabs.Trigger.Icon
            sf="safari"
            src={<NativeTabs.Trigger.VectorIcon family={MaterialIcons} name="explore" />}
          />
        </NativeTabs.Trigger>
        <NativeTabs.Trigger name="me">
          <NativeTabs.Trigger.Label>{t(m.mobileMe)}</NativeTabs.Trigger.Label>
          <NativeTabs.Trigger.Icon
            sf="person.crop.circle"
            src={<NativeTabs.Trigger.VectorIcon family={MaterialIcons} name="account-circle" />}
          />
        </NativeTabs.Trigger>
      </NativeTabs>
    </DeviceFilterProvider>
  );
}
