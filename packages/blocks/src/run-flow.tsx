import { runFlowMode, type RunFlowMode } from "@kipivo/protocol";
import { Select } from "@kipivo/ui";
import { useEffect, useId, useState } from "react";
import { useMessages } from "./shared";

const preferenceKey = "kipivo.runFlowMode";
export function useRunFlowPreference(modes: readonly RunFlowMode[]) {
  const [saved, setSaved] = useState<RunFlowMode>("run");
  useEffect(() => {
    try {
      setSaved(runFlowMode.safeParse(localStorage.getItem(preferenceKey)).data ?? "run");
    } catch {
      // Continue with the session preference if storage is unavailable.
    }
  }, []);
  function select(mode: RunFlowMode) {
    setSaved(mode);
    try {
      localStorage.setItem(preferenceKey, mode);
    } catch {
      // The current selection remains usable in this session.
    }
  }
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
