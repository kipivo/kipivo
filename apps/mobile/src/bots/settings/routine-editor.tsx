import type { MessageKey } from "@kipivo/i18n/copy";
import { useState } from "react";
import { Switch, View } from "react-native";
import { Action, Body, Field, Section, useCopy } from "../../ui";
import { SettingsActions, SettingsError, SettingsOptions } from "./controls";
import {
  makeRoutineDraft,
  parseRoutineDraft,
  type Routine,
  type RoutineDraft,
  type RoutineFields,
} from "./routine-draft";

const modes = [
  { value: "in_chat", label: "routine.mode.in_chat", hint: "routine.mode.in_chatHint" },
  { value: "alongside", label: "routine.mode.alongside", hint: "routine.mode.alongsideHint" },
] as const;

const errors = {
  endsAt: "routine.endsAtInvalid",
  cron: "routine.cronHint",
  timezone: "routine.timezoneHint",
  fields: "routine.fieldsInvalid",
} satisfies Record<string, MessageKey>;

export function RoutineEditor({
  routine,
  canEnable,
  busy,
  error,
  onSave,
  onCancel,
}: {
  routine: Routine | null;
  canEnable: boolean;
  busy: boolean;
  error: unknown;
  onSave: (fields: RoutineFields) => void;
  onCancel: () => void;
}) {
  const t = useCopy();
  const [draft, setDraft] = useState(() => makeRoutineDraft(routine, canEnable));
  const [validation, setValidation] = useState<MessageKey>();

  function change<Key extends keyof RoutineDraft>(key: Key, value: RoutineDraft[Key]) {
    setDraft((previous) => ({ ...previous, [key]: value }));
    setValidation(undefined);
  }

  function save() {
    const parsed = parseRoutineDraft(draft, routine);
    if (parsed.error) setValidation(errors[parsed.error]);
    else onSave(parsed.fields);
  }

  return (
    <Section title={t(routine ? "routine.edit" : "routine.add")}>
      <Field
        label={t("routine.name")}
        editable={!busy}
        maxLength={200}
        value={draft.name}
        onChangeText={(value) => change("name", value)}
      />
      <Field
        label={t("routine.prompt")}
        editable={!busy}
        multiline
        maxLength={32_000}
        value={draft.prompt}
        onChangeText={(value) => change("prompt", value)}
      />
      <SettingsOptions
        label="routine.mode"
        options={modes}
        value={draft.mode}
        disabled={busy}
        onChange={(value) => change("mode", value)}
      />
      <Field
        label={t("routine.cron")}
        placeholder="0 9 * * 1-5"
        autoCorrect={false}
        autoCapitalize="none"
        editable={!busy}
        maxLength={120}
        value={draft.cron}
        onChangeText={(value) => change("cron", value)}
      />
      <Body tone="muted">{t("routine.cronHint")}</Body>
      <Field
        label={t("routine.timezone")}
        autoCorrect={false}
        autoCapitalize="none"
        editable={!busy}
        maxLength={100}
        value={draft.timezone}
        onChangeText={(value) => change("timezone", value)}
      />
      <Body tone="muted">{t("routine.timezoneHint")}</Body>
      <Field
        label={t("routine.endsAtUtc")}
        autoCorrect={false}
        editable={!busy}
        placeholder="YYYY-MM-DD HH:mm"
        maxLength={16}
        value={draft.endsAt}
        onChangeText={(value) => change("endsAt", value)}
      />
      <Body tone="muted">{t("routine.endsAtHint")}</Body>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <Body>{t("routine.onlyNotify")}</Body>
        <Switch
          accessibilityLabel={t("routine.onlyNotify")}
          value={draft.onlyNotifyOnChange ?? false}
          disabled={busy}
          onValueChange={(value) => change("onlyNotifyOnChange", value)}
        />
      </View>
      <View
        style={{
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 8,
        }}
      >
        <View style={{ flex: 1 }}>
          <Body>{t(draft.enabled ? "routine.enabled" : "routine.disabled")}</Body>
        </View>
        <Switch
          accessibilityLabel={t("routine.enabled")}
          value={draft.enabled}
          disabled={busy || (!canEnable && !draft.enabled)}
          onValueChange={(value) => change("enabled", value)}
        />
      </View>
      {!canEnable && <Body tone="muted">{t("routine.projectRequired")}</Body>}
      {validation && (
        <View accessibilityLiveRegion="polite">
          <Body tone="danger">{t(validation)}</Body>
        </View>
      )}
      <SettingsError error={error} />
      <SettingsActions>
        <Action
          label={t(busy ? "botSettings.saving" : "botSettings.save")}
          disabled={
            busy ||
            (draft.enabled && !canEnable) ||
            !draft.name.trim() ||
            !draft.prompt.trim() ||
            !draft.cron.trim() ||
            !draft.timezone.trim()
          }
          onPress={save}
        />
        <Action
          label={t("botSettings.cancel")}
          kind="secondary"
          disabled={busy}
          onPress={onCancel}
        />
      </SettingsActions>
    </Section>
  );
}
