import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { runFlowMode, type RunFlowMode } from "@kipivo/protocol";
import * as SecureStore from "expo-secure-store";
import { useEffect, useState } from "react";
import { Action, Section } from "./ui";

const flowLabels = {
  run: m.runFlowRun,
  analyze_then_do: m.runFlowAnalyzeThenDo,
  wait_for_go: m.runFlowWaitForGo,
} satisfies Record<RunFlowMode, typeof m.runFlowRun>;

const key = "kipivo.runFlowMode";
export function useRunFlowPreference(modes: readonly RunFlowMode[]) {
  const [saved, setSaved] = useState<RunFlowMode>("run");
  useEffect(() => {
    let active = true;
    void SecureStore.getItemAsync(key)
      .then((value) => {
        if (active) setSaved(runFlowMode.safeParse(value).data ?? "run");
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);
  return {
    value: modes.includes(saved) ? saved : ("run" as const),
    select: (mode: RunFlowMode) => {
      setSaved(mode);
      void SecureStore.setItemAsync(key, mode).catch(() => undefined);
    },
  };
}

export function RunFlowChoices({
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
  const { t } = useLocale();
  if (modes.length < 2) return null;
  return (
    <Section title={t(m.runFlowLabel)}>
      {modes.map((mode) => (
        <Action
          key={mode}
          label={t(flowLabels[mode])}
          kind={value === mode ? "primary" : "secondary"}
          disabled={disabled}
          onPress={() => select(mode)}
        />
      ))}
    </Section>
  );
}
