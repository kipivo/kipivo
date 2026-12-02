import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { useState } from "react";
import { Switch, View } from "react-native";
import { Action, Body, Field, Section } from "../../ui";
import { SettingsActions, SettingsError, SettingsOptions } from "./controls";
import {
  makeRoutineDraft,
  parseRoutineDraft,
  type Routine,
  type RoutineDraft,
  type RoutineFields,
} from "./routine-draft";

const modes = [
  { value: "in_chat", label: m.routineModeInChat, hint: m.routineModeInChatHint },
  { value: "alongside", label: m.routineModeAlongside, hint: m.routineModeAlongsideHint },
] as const;

const errors = {
  endsAt: m.routineEndsAtInvalid,
  cron: m.routineCronHint,
  timezone: m.routineTimezoneHint,
  fields: m.routineFieldsInvalid,
};
type ValidationError = keyof typeof errors;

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
  const { t } = useLocale();
  const [draft, setDraft] = useState(() => makeRoutineDraft(routine, canEnable));
  const [validation, setValidation] = useState<ValidationError>();

  function change<Key extends keyof RoutineDraft>(key: Key, value: RoutineDraft[Key]) {
    setDraft((previous) => ({ ...previous, [key]: value }));
    setValidation(undefined);
  }

  function save() {
    const parsed = parseRoutineDraft(draft, routine);
    if (parsed.error) setValidation(parsed.error);
    else onSave(parsed.fields);
  }

  return (
    <Section title={t(routine ? m.routineEdit : m.routineAdd)}>
      <Field
        label={t(m.routineName)}
        editable={!busy}
        maxLength={200}
        value={draft.name}
        onChangeText={(value) => change("name", value)}
      />
      <Field
        label={t(m.routinePrompt)}
        editable={!busy}
        multiline
        maxLength={32_000}
        value={draft.prompt}
        onChangeText={(value) => change("prompt", value)}
      />
      <SettingsOptions
        label={t(m.routineMode)}
        options={modes.map(({ value, label, hint }) => ({
          value,
          label: t(label),
          hint: t(hint),
        }))}
        value={draft.mode}
        disabled={busy}
        onChange={(value) => change("mode", value)}
      />
      <Field
        label={t(m.routineCron)}
        placeholder="0 9 * * 1-5"
        autoCorrect={false}
        autoCapitalize="none"
        editable={!busy}
        maxLength={120}
        value={draft.cron}
        onChangeText={(value) => change("cron", value)}
      />
      <Body tone="muted">{t(m.routineCronHint)}</Body>
      <Field
        label={t(m.routineTimezone)}
        autoCorrect={false}
        autoCapitalize="none"
        editable={!busy}
        maxLength={100}
        value={draft.timezone}
        onChangeText={(value) => change("timezone", value)}
      />
      <Body tone="muted">{t(m.routineTimezoneHint)}</Body>
      <Field
        label={t(m.routineEndsAtUtc)}
        autoCorrect={false}
        editable={!busy}
        placeholder="YYYY-MM-DD HH:mm"
        maxLength={16}
        value={draft.endsAt}
        onChangeText={(value) => change("endsAt", value)}
      />
      <Body tone="muted">{t(m.routineEndsAtHint)}</Body>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <Body>{t(m.routineOnlyNotify)}</Body>
        <Switch
          accessibilityLabel={t(m.routineOnlyNotify)}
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
          <Body>{t(draft.enabled ? m.routineEnabled : m.routineDisabled)}</Body>
        </View>
        <Switch
          accessibilityLabel={t(m.routineEnabled)}
          value={draft.enabled}
          disabled={busy || (!canEnable && !draft.enabled)}
          onValueChange={(value) => change("enabled", value)}
        />
      </View>
      {!canEnable && <Body tone="muted">{t(m.routineProjectRequired)}</Body>}
      {validation && (
        <View accessibilityLiveRegion="polite">
          <Body tone="danger">{t(errors[validation])}</Body>
        </View>
      )}
      <SettingsError error={error} />
      <SettingsActions>
        <Action
          label={t(busy ? m.botSettingsSaving : m.botSettingsSave)}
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
          label={t(m.botSettingsCancel)}
          kind="secondary"
          disabled={busy}
          onPress={onCancel}
        />
      </SettingsActions>
    </Section>
  );
}
