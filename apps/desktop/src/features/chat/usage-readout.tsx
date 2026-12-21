import type { ContextUsage } from "@kipivo/client/agent";
import { useLocale, useTranslations } from "@kipivo/i18n/desktop";
import type { ReactNode } from "react";

export function UsageReadout({ usage, action }: { usage: ContextUsage; action?: ReactNode }) {
  const t = useTranslations("app");
  const { locale } = useLocale();
  const percent = Math.round((usage.used / usage.window) * 100);
  const format = new Intl.NumberFormat(locale);
  return (
    <section>
      <h3 className="mb-1.5 text-xs font-medium text-secondary">{t("usage.title")}</h3>
      <div className="divide-y divide-line rounded-xl bg-hover px-3 text-[13px]">
        <div className="py-2.5">
          <div className="flex items-center justify-between gap-1">
            <span>{t("usage.context")}</span>
            <span className="tabular-nums">
              {usage.estimated && "≈ "}
              {format.format(usage.used)} / {format.format(usage.window)}
            </span>
          </div>
          <div className="mt-2 h-1 overflow-hidden rounded-full bg-ink/10">
            <div
              className="h-full rounded-full bg-accent"
              style={{ width: Math.min(100, percent) + "%" }}
            />
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 py-2">
          <span>{t("usage.count", { count: usage.compactions })}</span>
          {action}
        </div>
      </div>
    </section>
  );
}
