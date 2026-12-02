import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { runFlowMode, type RunFlowMode } from "@kipivo/protocol";
import { Select } from "@kipivo/ui";
import { useId } from "react";
import { useConsolePrefs, useHydrateConsolePrefs } from "./store/console-prefs";

const flowLabels = {
  run: m.runFlowRun,
  analyze_then_do: m.runFlowAnalyzeThenDo,
  wait_for_go: m.runFlowWaitForGo,
} satisfies Record<RunFlowMode, typeof m.runFlowRun>;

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
  compact = false,
}: {
  modes: readonly RunFlowMode[];
  value: RunFlowMode;
  select: (mode: RunFlowMode) => void;
  disabled?: boolean;
  compact?: boolean;
}) {
  const id = useId();
  const { t } = useLocale();
  if (modes.length < 2) return null;
  return (
    <Select
      id={id}
      label={compact ? undefined : t(m.runFlowLabel)}
      aria-label={compact ? t(m.runFlowLabel) : undefined}
      size={compact ? "sm" : undefined}
      className={compact ? "w-auto" : undefined}
      disabled={disabled}
      value={value}
      items={modes.map((mode) => ({ value: mode, label: t(flowLabels[mode]) }))}
      onValueChange={(mode) => {
        const parsed = runFlowMode.safeParse(mode);
        if (parsed.success && modes.includes(parsed.data)) select(parsed.data);
      }}
    />
  );
}
