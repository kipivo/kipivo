import NativeSegmentedControl from "@expo/ui/community/segmented-control";
import MaterialIcons from "@expo/vector-icons/MaterialIcons";
import type { ComponentProps, ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useTheme } from "./theme";

export type NativeIconName = ComponentProps<typeof MaterialIcons>["name"];

export function NativeIcon({ name, size = 22 }: { name: NativeIconName; size?: number }) {
  const theme = useTheme();
  return <MaterialIcons name={name} size={size} color={theme.accent} accessible={false} />;
}

export function GroupedCard({ title, children }: { title?: string; children: ReactNode }) {
  const theme = useTheme();
  return (
    <View style={styles.group}>
      {title && (
        <Text accessibilityRole="header" style={[styles.groupTitle, { color: theme.muted }]}>
          {title}
        </Text>
      )}
      <View style={[styles.card, { backgroundColor: theme.panel, borderColor: theme.line }]}>
        {children}
      </View>
    </View>
  );
}

export type GroupedPosition = "single" | "first" | "middle" | "last";

export function GroupedRow({
  title,
  detail,
  detailLines,
  icon,
  value,
  accessory,
  onPress,
  selected,
  last,
  position,
}: {
  title: string;
  detail?: string;
  detailLines?: number;
  icon?: NativeIconName;
  value?: string;
  accessory?: ReactNode;
  onPress?: () => void;
  selected?: boolean;
  last?: boolean;
  position?: GroupedPosition;
}) {
  const theme = useTheme();
  const isTop = position === "single" || position === "first";
  const isBottom = position === "single" || position === "last";
  const content = (
    <>
      {icon && <NativeIcon name={icon} />}
      <View style={styles.text}>
        <Text style={[styles.rowTitle, { color: theme.ink }]}>{title}</Text>
        {detail && (
          <Text numberOfLines={detailLines} style={[styles.rowDetail, { color: theme.muted }]}>
            {detail}
          </Text>
        )}
      </View>
      {value && <Text style={[styles.value, { color: theme.muted }]}>{value}</Text>}
      {accessory ??
        (selected ? (
          <NativeIcon name="check" size={20} />
        ) : onPress && selected === undefined ? (
          <NativeIcon name="chevron-right" size={18} />
        ) : null)}
    </>
  );
  const style = [
    styles.row,
    { borderBottomColor: theme.line },
    last && !position && styles.lastRow,
    position && {
      backgroundColor: theme.panel,
      borderLeftWidth: StyleSheet.hairlineWidth,
      borderRightWidth: StyleSheet.hairlineWidth,
      borderColor: theme.line,
      borderTopWidth: isTop ? StyleSheet.hairlineWidth : 0,
      borderTopLeftRadius: isTop ? 14 : 0,
      borderTopRightRadius: isTop ? 14 : 0,
      borderBottomLeftRadius: isBottom ? 14 : 0,
      borderBottomRightRadius: isBottom ? 14 : 0,
    },
  ];
  return onPress ? (
    <Pressable
      accessibilityRole={selected === undefined ? "button" : "radio"}
      accessibilityState={selected === undefined ? undefined : { checked: selected }}
      onPress={onPress}
      style={({ pressed }) => [...style, pressed && { backgroundColor: theme.sunken }]}
    >
      {content}
    </Pressable>
  ) : (
    <View style={style}>{content}</View>
  );
}

export function SegmentedControl({
  values,
  selectedIndex,
  onSelect,
  label,
}: {
  values: string[];
  selectedIndex: number;
  onSelect: (index: number) => void;
  label: string;
}) {
  const theme = useTheme();
  return (
    <NativeSegmentedControl
      values={values}
      selectedIndex={selectedIndex}
      onChange={({ nativeEvent }) => onSelect(nativeEvent.selectedSegmentIndex)}
      accessibilityLabel={label}
      appearance={theme.dark ? "dark" : "light"}
      style={styles.segmented}
    />
  );
}

export function EmptyState({ title, detail }: { title: string; detail?: string }) {
  const theme = useTheme();
  return (
    <View style={[styles.empty, { backgroundColor: theme.sunken, borderColor: theme.line }]}>
      <Text
        accessibilityRole="header"
        style={[styles.rowTitle, { color: theme.ink, textAlign: "center" }]}
      >
        {title}
      </Text>
      {detail && (
        <Text style={[styles.rowDetail, { color: theme.muted, textAlign: "center" }]}>
          {detail}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  group: { gap: 7 },
  groupTitle: { fontSize: 13, fontWeight: "600", paddingHorizontal: 12 },
  card: { borderRadius: 14, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 52,
    paddingVertical: 9,
    paddingHorizontal: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  lastRow: { borderBottomWidth: 0 },
  text: { flex: 1, gap: 3 },
  rowTitle: { fontSize: 16, fontWeight: "600" },
  rowDetail: { fontSize: 13, lineHeight: 18 },
  value: { flexShrink: 0, maxWidth: "40%", fontSize: 13, textAlign: "right" },
  segmented: { minHeight: 48 },
  empty: {
    flex: 1,
    minHeight: 104,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    justifyContent: "center",
    alignItems: "center",
    padding: 22,
    gap: 5,
  },
});
