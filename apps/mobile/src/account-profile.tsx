import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { Action, Section } from "./ui";

export function AccountProfileChoices({
  profiles,
  value,
  onChange,
  disabled,
}: {
  profiles: readonly string[];
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  const { t } = useLocale();
  if (!profiles.length) return null;
  const current = profiles.includes(value) ? value : "";
  return (
    <Section title={t(m.commandAccountProfile)}>
      {["", ...profiles].map((item) => (
        <Action
          key={item}
          label={item || t(m.commandDefaultProfile)}
          kind={item === current ? "primary" : "secondary"}
          disabled={disabled}
          onPress={() => onChange(item)}
        />
      ))}
    </Section>
  );
}
