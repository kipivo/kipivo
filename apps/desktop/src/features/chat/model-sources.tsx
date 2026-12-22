import { useTranslations } from "@kipivo/i18n/desktop";
import { ArrowLeft, Check, ChevronRight, KeyRound, RefreshCw } from "lucide-react";
import { useEffect, useRef } from "react";
import { sourceKey, type ChatModel } from "../../lib/agent.ts";
import { ModelIcon } from "./model-icon.tsx";

export function groupSources(models: ChatModel[], source: (model: ChatModel) => string) {
  const groups = new Map<string, { model: ChatModel; label: string; count: number }>();
  for (const model of models) {
    const key = sourceKey(model);
    const group = groups.get(key);
    if (group) group.count++;
    else groups.set(key, { model, label: source(model), count: 1 });
  }
  return groups;
}

export function ModelSources({
  groups,
  current,
  refreshing,
  refreshModels,
  back,
  browse,
  manageProviders,
}: {
  current: string;
  refreshing: boolean;
  refreshModels: () => Promise<void>;
  groups: ReturnType<typeof groupSources>;
  back: () => void;
  manageProviders: () => void;
  browse: (key: string) => void;
}) {
  const t = useTranslations("app");
  const backButton = useRef<HTMLButtonElement>(null);
  useEffect(() => backButton.current?.focus(), []);
  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          back();
        }
      }}
    >
      <div className="flex items-center gap-2 border-b border-line px-2 py-1.5">
        <button
          type="button"
          ref={backButton}
          className="tool"
          onClick={back}
          aria-label={t("models.back")}
        >
          <ArrowLeft size={16} />
        </button>
        <h2 className="min-w-0 flex-1 truncate font-medium">{t("models.providers")}</h2>
        <button
          type="button"
          className="tool text-xs"
          disabled={refreshing}
          onClick={() => {
            // The refresh button becomes disabled. Keep Escape inside this view in WebKit.
            backButton.current?.focus({ preventScroll: true });
            void refreshModels();
          }}
        >
          <RefreshCw size={14} className={refreshing ? "motion-safe:animate-spin" : undefined} />
          {t(refreshing ? "models.refreshing" : "models.refresh")}
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2">
        <div aria-busy={refreshing}>
          {Array.from(groups, ([key, { model, label, count }]) => (
            <button
              type="button"
              key={key}
              className="flex w-full items-center gap-2 rounded-md px-2 py-2 hover:bg-hover"
              title={label}
              aria-current={key === current}
              onClick={() => browse(key)}
            >
              <ModelIcon model={model} size={18} />
              <span className="min-w-0 flex-1 truncate text-left">{label}</span>
              {model.id && (
                <span className="text-xs text-secondary">{t("models.count", { count })}</span>
              )}
              {key === current ? (
                <Check size={14} />
              ) : (
                <ChevronRight size={14} className="text-secondary" />
              )}
            </button>
          ))}
        </div>
        <div className="mt-2 border-t border-line px-2 pt-3">
          <h3 className="font-medium">{t("models.add")}</h3>
          <button
            type="button"
            className="tool -ml-2 mt-1 text-accent"
            aria-haspopup="dialog"
            onClick={manageProviders}
          >
            <KeyRound size={15} />
            {t("providers.title")}
          </button>
          <p className="mt-1 text-[13px] text-secondary">{t("models.setup")}</p>
        </div>
      </div>
    </div>
  );
}
