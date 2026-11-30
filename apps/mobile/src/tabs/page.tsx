import type { ReactNode } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useTheme } from "../theme";

export const tabPadding = {
  paddingBottom: 24,
  paddingHorizontal: 16,
  paddingTop: 6,
};

export const tabColumn = {
  width: "100%" as const,
  maxWidth: 720,
  alignSelf: "center" as const,
};

export function TabPage({
  title,
  leading,
  trailing,
  scroll,
  children,
}: {
  title: string;
  leading?: ReactNode;
  trailing?: ReactNode;
  scroll?: boolean;
  children: ReactNode;
}) {
  const theme = useTheme();
  return (
    <SafeAreaView
      edges={["top", "left", "right"]}
      style={{ flex: 1, backgroundColor: theme.canvas }}
    >
      <View style={styles.header}>
        {(leading || trailing) && (
          <View style={styles.actions}>
            <View style={{ flex: 1 }}>{leading}</View>
            {trailing}
          </View>
        )}
        <Text accessibilityRole="header" style={[styles.title, { color: theme.ink }]}>
          {title}
        </Text>
      </View>
      {scroll ? (
        <ScrollView contentContainerStyle={[tabPadding, tabColumn, { gap: 16 }]}>
          {children}
        </ScrollView>
      ) : (
        children
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  header: {
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 12,
    gap: 12,
    maxWidth: 720,
    width: "100%",
    alignSelf: "center",
  },
  actions: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  title: { fontSize: 30, fontWeight: "700", letterSpacing: -0.6 },
});
