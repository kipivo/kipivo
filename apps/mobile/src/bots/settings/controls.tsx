import { keys, type KipivoClient } from "@kipivo/client/react";
import { actionErrorMessage } from "@kipivo/i18n/errors";
import { type MessageKey } from "@kipivo/i18n/copy";
import { useLocale } from "@kipivo/i18n";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Alert, StyleSheet, Text, View } from "react-native";
import { useTheme } from "../../theme";
import { Body, LoadError, Pending, Row, Section, useCopy } from "../../ui";

export type BotSettingsProps = { client: KipivoClient; workspaceId: string; botId: string };

export function useSettingsMutation<Input, Output>(
  workspaceId: string,
  mutationFn: (input: Input) => Promise<Output>,
) {
  const cache = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: () => cache.invalidateQueries({ queryKey: keys.workspace(workspaceId) }),
  });
}

export function SettingsError({ error }: { error: unknown }) {
  const locale = useLocale();
  return error ? (
    <View accessibilityLiveRegion="polite">
      <Body tone="danger">{actionErrorMessage(error, locale)}</Body>
    </View>
  ) : null;
}

export function useConfirmRemove() {
  const t = useCopy();
  return (label: MessageKey, hint: MessageKey, remove: () => void) =>
    Alert.alert(t(label), t(hint), [
      { text: t("botSettings.cancel"), style: "cancel" },
      { text: t(label), style: "destructive", onPress: remove },
    ]);
}

export function SettingsList<T>({
  query,
  empty,
  children,
}: {
  query: { data?: T[]; isPending: boolean; isError: boolean; refetch: () => void };
  empty: MessageKey;
  children: (items: T[]) => ReactNode;
}) {
  const t = useCopy();
  if (query.isPending) return <Pending />;
  if (query.isError || !query.data) return <LoadError retry={query.refetch} />;
  return query.data.length ? (
    <Section>{children(query.data)}</Section>
  ) : (
    <Body tone="muted">{t(empty)}</Body>
  );
}

export function SettingsActions({ children }: { children: ReactNode }) {
  return <View style={styles.actions}>{children}</View>;
}

export function SettingsItem({ children }: { children: ReactNode }) {
  const theme = useTheme();
  return (
    <View style={[styles.item, { backgroundColor: theme.panel, borderColor: theme.line }]}>
      {children}
    </View>
  );
}

export function SettingsOptions<T extends string>({
  label,
  options,
  value,
  disabled,
  onChange,
}: {
  label: MessageKey;
  options: readonly { value: T; label: MessageKey; hint: MessageKey }[];
  value: T;
  disabled?: boolean;
  onChange: (value: T) => void;
}) {
  const t = useCopy();
  const theme = useTheme();
  return (
    <Section>
      <Body>{t(label)}</Body>
      {options.map((option) => (
        <Row
          key={option.value}
          title={t(option.label)}
          detail={t(option.hint)}
          selected={value === option.value}
          disabled={disabled}
          onPress={() => onChange(option.value)}
          badge={
            <View
              style={[
                styles.radio,
                { borderColor: value === option.value ? theme.accent : theme.muted },
              ]}
            >
              {value === option.value && (
                <View style={[styles.radioDot, { backgroundColor: theme.accent }]} />
              )}
            </View>
          }
        />
      ))}
    </Section>
  );
}

export function SettingsDate({
  label,
  iso,
  timeZone,
}: {
  label: MessageKey;
  iso: string;
  timeZone?: string;
}) {
  const t = useCopy();
  const locale = useLocale();
  return (
    <Body tone="muted">
      {t(label)} ·{" "}
      {new Date(iso).toLocaleString(
        locale,
        timeZone ? { timeZone, timeZoneName: "short" } : undefined,
      )}
    </Body>
  );
}

export function SelectableSetting({
  children,
  monospace,
}: {
  children: string;
  monospace?: boolean;
}) {
  const theme = useTheme();
  return (
    <Text
      selectable
      style={{
        color: theme.ink,
        fontSize: 15,
        lineHeight: 22,
        fontFamily: monospace ? theme.mono : undefined,
      }}
    >
      {children}
    </Text>
  );
}

const styles = StyleSheet.create({
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  item: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 12, padding: 14, gap: 8 },
  radio: {
    width: 20,
    height: 20,
    borderWidth: 1,
    borderRadius: 10,
    justifyContent: "center",
    alignItems: "center",
  },
  radioDot: { width: 10, height: 10, borderRadius: 5 },
});
