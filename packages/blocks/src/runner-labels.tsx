import { runnerLabels } from "@kipivo/protocol";
import { Input } from "@kipivo/ui";
import { useMessages } from "./shared";

export const parseLabelInput = (text: string) =>
  runnerLabels.safeParse([
    ...new Set(
      text
        .trim()
        .split(/[\s,]+/)
        .filter(Boolean),
    ),
  ]);

export function RunnerLabelsInput({
  value,
  onChange,
  disabled,
}: {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  const { t } = useMessages();
  const valid = parseLabelInput(value).success;
  return (
    <label className="grid min-w-0 gap-1.5">
      <span className="text-xs font-semibold text-muted-foreground">
        {t("routing.requiredLabels")}
      </span>
      <Input
        value={value}
        placeholder={t("routing.labelsHint")}
        maxLength={1568}
        disabled={disabled}
        aria-invalid={!valid}
        onChange={(event) => onChange(event.target.value)}
      />
      {!valid && (
        <span role="alert" className="text-xs text-destructive">
          {t("routing.invalidLabels")}
        </span>
      )}
    </label>
  );
}
