import { translate, type MessageKey } from "@kipivo/i18n/copy";
import { useLocale } from "@kipivo/i18n";
import type { ReactNode } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputProps,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useTheme } from "./theme";

export function useCopy() {
  const locale = useLocale();
  return (key: MessageKey, values?: Parameters<typeof translate>[2]) =>
    translate(locale, key, values);
}

export function Screen({
  children,
  adjustForKeyboard,
  includeTopInset,
}: {
  children: ReactNode;
  adjustForKeyboard?: boolean;
  includeTopInset?: boolean;
}) {
  const theme = useTheme();
  return (
    <SafeAreaView
      edges={includeTopInset ? ["top", "bottom", "left", "right"] : ["bottom", "left", "right"]}
      style={{ flex: 1, backgroundColor: theme.canvas }}
    >
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={styles.screen}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets={adjustForKeyboard}
      >
        {children}
      </ScrollView>
    </SafeAreaView>
  );
}

export function Section({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <View style={styles.section}>
      {title && <Heading>{title}</Heading>}
      {children}
    </View>
  );
}

export function Heading({ children }: { children: ReactNode }) {
  const theme = useTheme();
  return (
    <Text accessibilityRole="header" style={{ color: theme.ink, fontSize: 21, fontWeight: "700" }}>
      {children}
    </Text>
  );
}

export function Body({
  children,
  tone = "ink",
}: {
  children: ReactNode;
  tone?: "ink" | "muted" | "danger";
}) {
  const theme = useTheme();
  return <Text style={{ color: theme[tone], fontSize: 15, lineHeight: 22 }}>{children}</Text>;
}

export type ActionProps = {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  kind?: "primary" | "secondary";
};
export function Action({ label, onPress, disabled, kind = "primary" }: ActionProps) {
  const theme = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.action,
        {
          backgroundColor: kind === "primary" ? theme.accent : theme.panel,
          borderColor: kind === "primary" ? theme.accent : theme.line,
          opacity: disabled || pressed ? 0.62 : 1,
        },
      ]}
    >
      <Text
        style={{
          color: kind === "primary" ? theme.onAccent : theme.accent,
          fontSize: 16,
          fontWeight: "600",
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

export function Row({
  title,
  detail,
  onPress,
  expanded,
  selected,
  disabled,
  badge,
}: {
  title: string;
  detail?: string;
  onPress?: () => void;
  expanded?: boolean;
  selected?: boolean;
  disabled?: boolean;
  badge?: ReactNode;
}) {
  const theme = useTheme();
  const content = (
    <>
      <View style={{ flex: 1, gap: 3 }}>
        <Text style={{ color: theme.ink, fontSize: 16, fontWeight: "600" }}>{title}</Text>
        {detail && <Body tone="muted">{detail}</Body>}
      </View>
      {badge}
    </>
  );
  const style = [styles.row, { backgroundColor: theme.panel, borderColor: theme.line }];
  return onPress ? (
    <Pressable
      accessibilityRole={selected === undefined ? "button" : "radio"}
      accessibilityState={{ expanded, checked: selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [...style, { opacity: pressed ? 0.65 : 1 }]}
    >
      {content}
    </Pressable>
  ) : (
    <View style={style}>{content}</View>
  );
}

export function Badge({
  label,
  tone = "muted",
}: {
  label: string;
  tone?: "muted" | "accent" | "positive" | "warning" | "danger";
}) {
  const theme = useTheme();
  return (
    <Text style={[styles.badge, { color: theme[tone], borderColor: theme[tone] }]}>{label}</Text>
  );
}

export function Field({ label, ...props }: TextInputProps & { label: string }) {
  const theme = useTheme();
  return (
    <View style={{ gap: 5 }}>
      <Body>{label}</Body>
      <TextInput
        {...props}
        accessibilityLabel={label}
        placeholderTextColor={theme.muted}
        style={[
          styles.field,
          { color: theme.ink, backgroundColor: theme.panel, borderColor: theme.line },
          props.multiline && { minHeight: 104, textAlignVertical: "top" },
        ]}
      />
    </View>
  );
}

export function Pending() {
  const t = useCopy();
  const theme = useTheme();
  return (
    <View style={{ padding: 24, alignItems: "center" }}>
      <ActivityIndicator color={theme.accent} accessibilityLabel={t("mobile.loading")} />
    </View>
  );
}

export function LoadError({ retry }: { retry?: () => void }) {
  const t = useCopy();
  return (
    <Section>
      <Body tone="danger">{t(retry ? "mobile.loadError" : "mobile.notFound")}</Body>
      {retry && <Action label={t("mobile.retry")} kind="secondary" onPress={retry} />}
    </Section>
  );
}

const styles = StyleSheet.create({
  screen: {
    padding: 16,
    paddingBottom: 28,
    gap: 22,
    width: "100%",
    maxWidth: 720,
    alignSelf: "center",
  },
  section: { gap: 9 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    minHeight: 52,
    gap: 8,
    padding: 12,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 10,
  },
  action: {
    minHeight: 48,
    justifyContent: "center",
    alignItems: "center",
    padding: 10,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
  },
  badge: {
    alignSelf: "center",
    fontSize: 12,
    fontWeight: "600",
    borderRadius: 7,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 7,
    paddingVertical: 4,
  },
  field: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 9,
    minHeight: 48,
    padding: 11,
    fontSize: 16,
  },
});

export { EmptyState, GroupedCard, GroupedRow, NativeIcon, SegmentedControl } from "./grouped-ui";
