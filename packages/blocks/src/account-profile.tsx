import { useId } from "react";
import { Select } from "@kipivo/ui";
import { useMessages } from "./shared";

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
  const { t } = useMessages();
  if (!profiles?.length) return null;
  return (
    <Select
      id={id}
      label={t("command.accountProfile")}
      items={[
        { value: "", label: t("command.defaultProfile") },
        ...profiles.map((label) => ({ value: label, label })),
      ]}
      value={profiles.includes(value) ? value : ""}
      onValueChange={(item) => onChange(item ?? "")}
      disabled={disabled}
    />
  );
}
