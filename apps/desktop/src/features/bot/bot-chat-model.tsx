import { ModelPicker } from "@kipivo/ui/web";
import { useTranslations } from "@kipivo/i18n/desktop";
import { chatTarget, modelLabel, type ChatModel } from "../../lib/bot-chat-model";

export function BotChatModel({
  primary,
  models,
  value,
  onChange,
  disabled,
  smart = false,
}: {
  primary: string;
  models: ChatModel[];
  value: string;
  onChange: (selection: string) => void;
  disabled: boolean;
  smart?: boolean;
}) {
  const t = useTranslations();
  const { model, stale } = chatTarget(models, primary, value);
  const main = models.find((m) => m.name === primary);
  return (
    <ModelPicker
      className="max-w-72 min-w-0"
      size="sm"
      aria-label={t("studio.chatModel")}
      value={value}
      hint={value === "auto" ? t("studio.routeHelp") : model?.origin}
      disabled={disabled}
      onChange={onChange}
      error={stale ? t("studio.reselect") : undefined}
      options={[
        {
          value: "",
          label: [t("studio.defaultModel"), main ? modelLabel(main) : primary]
            .filter(Boolean)
            .join(" · "),
          description: main?.origin,
        },
        ...(smart ? [{ value: "auto", label: t("studio.route") }] : []),
        ...models
          .filter((m) => m.name !== primary || m.modelRevision === value)
          .map((m) => ({
            value: m.modelRevision,
            label: modelLabel(m),
            description: m.origin,
          })),
      ]}
    />
  );
}
