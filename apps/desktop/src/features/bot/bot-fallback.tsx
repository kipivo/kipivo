import { useTranslations } from "@kipivo/i18n/desktop";
import { Select, Button } from "@kipivo/ui/web";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { useMemo } from "react";
import { modelLabel, type ChatModel } from "../../lib/bot-chat-model";

// Consent is for this draft only. A changed destination, a new thread, or
// a different primary must never inherit a previous fallback selection.
export function useFallback(scope: string, primary: ChatModel | undefined, models: ChatModel[]) {
  const revision = primary?.modelRevision;
  const store = useMemo(() => createStore<string>(() => ""), [scope, revision]);
  const selected = useStore(store);
  const choices = primary ? models.filter((item) => item.name !== primary.name) : [];
  const backup = choices.find((item) => item.modelRevision === selected);
  return {
    choices,
    selected,
    choose: (value: string) => store.setState(value),
    input:
      primary && backup
        ? {
            modelProfile: primary.name,
            modelRevision: primary.modelRevision,
            fallback: { modelProfile: backup.name, modelRevision: backup.modelRevision },
          }
        : undefined,
    stale: !!selected && !backup,
    backup,
  };
}

export function FallbackPicker({
  value,
  disabled,
}: {
  value: ReturnType<typeof useFallback>;
  disabled: boolean;
}) {
  const t = useTranslations();
  if (!value.choices.length && !value.stale) return null;
  return (
    <div className="min-w-0 max-w-full text-xs">
      <Select
        size="sm"
        className="w-36 max-w-full"
        aria-label={t("studio.fallback")}
        disabled={disabled}
        options={[
          { value: "off", label: t("studio.fallbackOff") },
          ...value.choices.map((m) => ({
            value: m.modelRevision,
            label: modelLabel(m),
            description: m.origin,
          })),
        ]}
        placeholder={t("studio.fallbackOff")}
        value={value.stale ? null : value.selected || "off"}
        onChange={(v) => value.choose(!v || v === "off" ? "" : v)}
      />
      {value.stale && <p role="alert">{t("studio.reselect")}</p>}
    </div>
  );
}

export function FallbackNotice({ backup }: { backup: ChatModel }) {
  const t = useTranslations();
  return (
    <p className="text-xs break-words text-muted-foreground">
      {t("studio.fallbackHint", { name: [backup.name, backup.modelId, backup.origin].join(" · ") })}
    </p>
  );
}

export function RetryReply({ disabled, onRetry }: { disabled: boolean; onRetry: () => void }) {
  const t = useTranslations();
  return (
    <Button size="sm" type="button" disabled={disabled} onClick={onRetry}>
      {t("studio.retryNow")}
    </Button>
  );
}
