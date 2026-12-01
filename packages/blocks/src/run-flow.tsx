import { runFlowMode, type RunFlowMode } from "@kipivo/protocol";
import { Select } from "@kipivo/ui";
import { useId } from "react";
import { useMessages } from "./shared";
import { useConsolePrefs, useHydrateConsolePrefs } from "./store/console-prefs";

export function useRunFlowPreference(modes: readonly RunFlowMode[]) {
  useHydrateConsolePrefs();
  const saved = useConsolePrefs((state) => state.runFlowMode);
  const select = useConsolePrefs((state) => state.setRunFlowMode);
  return { value: modes.includes(saved) ? saved : ("run" as const), select };
}

export function RunFlowSelect({
  modes,
  value,
  select,
  disabled,
}: {
  modes: readonly RunFlowMode[];
  value: RunFlowMode;
  select: (mode: RunFlowMode) => void;
  disabled?: boolean;
}) {
  const id = useId();
  const { t } = useMessages();
  if (modes.length < 2) return null;
  return (
    <Select
      id={id}
      label={t("runFlow.label")}
      disabled={disabled}
      value={value}
      items={modes.map((mode) => ({ value: mode, label: t(`runFlow.${mode}`) }))}
      onValueChange={(mode) => {
        const parsed = runFlowMode.safeParse(mode);
        if (parsed.success && modes.includes(parsed.data)) select(parsed.data);
      }}
    />
  );
}
