import { Action, Section, useCopy } from "./ui";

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
  const t = useCopy();
  if (!profiles.length) return null;
  const current = profiles.includes(value) ? value : "";
  return (
    <Section title={t("command.accountProfile")}>
      {["", ...profiles].map((item) => (
        <Action
          key={item}
          label={item || t("command.defaultProfile")}
          kind={item === current ? "primary" : "secondary"}
          disabled={disabled}
          onPress={() => onChange(item)}
        />
      ))}
    </Section>
  );
}
