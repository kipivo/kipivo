import { useTranslations } from "@kipivo/i18n/desktop";
import { chatTarget, type ChatModel } from "../lib/bot-chat-model";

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
    <label className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs">
      <span className="text-muted-foreground">{t("studio.chatModel")}</span>
      <select
        className="min-w-0 max-w-64 truncate rounded-md border border-border bg-background px-2 py-1 text-foreground"
        aria-label={t("studio.chatModel")}
        value={value}
        title={
          value === "auto"
            ? t("studio.routeHelp")
            : model
              ? [model.name, model.modelId, model.origin].join(" · ")
              : undefined
        }
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">
          {t("studio.defaultModel")} · {primary}
          {main ? " · " + main.modelId : ""}
        </option>
        {smart && <option value="auto">{t("studio.route")}</option>}
        {stale && (
          <option disabled value={value}>
            {t("studio.unavailable")}
          </option>
        )}
        {models
          .filter((m) => m.name !== primary || m.modelRevision === value)
          .map((m) => (
            <option value={m.modelRevision} key={m.modelRevision}>
              {m.name} · {m.modelId} · {m.origin}
            </option>
          ))}
      </select>
      {stale && (
        <span role="alert" className="text-destructive">
          {t("studio.reselect")}
        </span>
      )}
    </label>
  );
}
