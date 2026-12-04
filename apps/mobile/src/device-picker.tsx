import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import {
  ArrowDown01Icon,
  Cancel01Icon,
  CloudIcon,
  LaptopIcon,
  LaptopPhoneSyncIcon,
} from "@kipivo/icons";
import BottomSheet, { BottomSheetScrollView } from "@expo/ui/community/bottom-sheet";
import { useRunners } from "@kipivo/client/react";
import { createContext, useContext, useRef, useState, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { sameDevice, type Device, type DeviceFilter, type Runner } from "./devices";
import { useSession } from "./session";
import { useTheme } from "./theme";
import {
  Action,
  Body,
  GroupedCard,
  GroupedRow,
  Heading,
  LoadError,
  NativeIcon,
  Pending,
} from "./ui";

const DeviceContext = createContext<{
  filter: DeviceFilter;
  select: (device: DeviceFilter) => void;
}>({ filter: "all", select() {} });

export const useDeviceFilter = () => useContext(DeviceContext).filter;

export function DeviceFilterProvider({ children }: { children: ReactNode }) {
  const [filter, select] = useState<DeviceFilter>("all");
  return <DeviceContext.Provider value={{ filter, select }}>{children}</DeviceContext.Provider>;
}

export function useDeviceName() {
  const { t } = useLocale();
  return (device?: Device) =>
    device?.kind === "sandbox"
      ? t(m.mobileCloudComputer)
      : (device?.name ?? t(m.mobileAutomaticDevice));
}

export function DevicePicker() {
  const { filter, select } = useContext(DeviceContext);
  const { client, workspaceId } = useSession();
  const runners = useRunners(client, workspaceId);
  const theme = useTheme();
  const { t } = useLocale();
  const sheet = useRef<BottomSheet>(null);
  const devices = runners.data ?? [];
  const current =
    typeof filter === "object" ? devices.find(({ id }) => id === filter.runnerId) : undefined;
  const label =
    filter === "sandbox"
      ? t(m.mobileCloudComputer)
      : (current?.name ?? t(filter === "all" ? m.mobileAllDevices : m.mobileChooseDevice));

  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${t(m.mobileChooseDevice)}, ${label}`}
        onPress={() => sheet.current?.expand()}
        style={({ pressed }) => [
          styles.capsule,
          { backgroundColor: theme.panel, borderColor: theme.line, opacity: pressed ? 0.7 : 1 },
        ]}
      >
        <NativeIcon icon={filter === "sandbox" ? CloudIcon : LaptopPhoneSyncIcon} size={19} />
        <Text style={[styles.label, { color: theme.ink }]} numberOfLines={1}>
          {label}
        </Text>
        <NativeIcon icon={ArrowDown01Icon} size={18} />
      </Pressable>
      <DevicePickerSheet
        sheet={sheet}
        filter={filter}
        runners={devices}
        pending={runners.isPending}
        error={runners.isError}
        refreshing={runners.isFetching}
        refresh={() => void runners.refetch()}
        select={(choice) => {
          select(choice);
          sheet.current?.close();
        }}
      />
    </>
  );
}

function DevicePickerSheet({
  sheet,
  filter,
  runners,
  pending,
  error,
  refreshing,
  refresh,
  select,
}: {
  sheet: React.RefObject<BottomSheet | null>;
  filter: DeviceFilter;
  runners: Runner[];
  pending: boolean;
  error: boolean;
  refreshing: boolean;
  refresh: () => void;
  select: (choice: DeviceFilter) => void;
}) {
  const theme = useTheme();
  const { t } = useLocale();
  const insets = useSafeAreaInsets();
  const local = runners.filter(({ kind }) => kind === "local");
  return (
    <BottomSheet
      ref={sheet}
      index={-1}
      snapPoints={["60%", "90%"]}
      enablePanDownToClose
      backgroundStyle={{ backgroundColor: theme.canvas }}
    >
      <BottomSheetScrollView
        contentContainerStyle={[
          styles.sheet,
          { backgroundColor: theme.canvas, paddingBottom: Math.max(20, insets.bottom) },
        ]}
      >
        <View style={styles.heading}>
          <Heading>{t(m.mobileChooseDevice)}</Heading>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t(m.mobileDismiss)}
            style={styles.dismiss}
            onPress={() => sheet.current?.close()}
          >
            <NativeIcon icon={Cancel01Icon} />
          </Pressable>
        </View>
        <GroupedCard>
          <GroupedRow
            title={t(m.mobileAllDevices)}
            icon={LaptopPhoneSyncIcon}
            selected={sameDevice(filter, "all")}
            onPress={() => select("all")}
          />
          <GroupedRow
            title={t(m.mobileCloudComputer)}
            icon={CloudIcon}
            selected={sameDevice(filter, "sandbox")}
            onPress={() => select("sandbox")}
          />
          {local.map((runner) => {
            const choice = { runnerId: runner.id };
            return (
              <GroupedRow
                key={runner.id}
                title={runner.name}
                detail={t(runner.online ? m.mobileOnline : m.mobileOffline)}
                icon={LaptopIcon}
                selected={sameDevice(filter, choice)}
                onPress={() => select(choice)}
              />
            );
          })}
        </GroupedCard>
        {pending ? (
          <Pending />
        ) : error ? (
          <LoadError />
        ) : (
          local.length === 0 && <Body tone="muted">{t(m.mobileNoRunners)}</Body>
        )}
        <Action
          kind="secondary"
          label={t(m.mobileRefreshDevices)}
          disabled={refreshing}
          onPress={refresh}
        />
      </BottomSheetScrollView>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  capsule: {
    minWidth: 48,
    minHeight: 48,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 24,
    paddingHorizontal: 12,
    gap: 7,
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    maxWidth: "100%",
  },
  label: { fontSize: 14, fontWeight: "600", flexShrink: 1 },
  sheet: { gap: 16, padding: 16 },
  heading: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 },
  dismiss: { width: 48, height: 48, alignItems: "center", justifyContent: "center" },
});
