import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { useId } from "react";
import { Select } from "@kipivo/ui";

export function AccountProfileSelect({
  profiles,
  value,
  onChange,
  disabled,
}: {
  profiles?: readonly string[];
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  const id = useId();
  const { t } = useLocale();
  if (!profiles?.length) return null;
  return (
    <Select
      id={id}
      label={t(m.commandAccountProfile)}
      items={[
        { value: "", label: t(m.commandDefaultProfile) },
        ...profiles.map((label) => ({ value: label, label })),
      ]}
      value={profiles.includes(value) ? value : ""}
      onValueChange={(item) => onChange(item ?? "")}
      disabled={disabled}
    />
  );
}
