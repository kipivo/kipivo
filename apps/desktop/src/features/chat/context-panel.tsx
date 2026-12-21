import type { ContextUsage } from "@kipivo/client/agent";
import { useTranslations } from "@kipivo/i18n/desktop";
import { KipivoIcon, MotionRoot, Popover } from "@kipivo/ui";
import { Gauge } from "lucide-react";
import { useId, useRef, useState } from "react";
import type { ChatModel } from "../../lib/agent.ts";
import { UsageReadout } from "./usage-readout.tsx";

export default function ContextPanel({
  model,
  usage,
  disabled,
  compact,
}: {
  model: ChatModel;
  usage: ContextUsage;
  disabled: boolean;
  compact: () => Promise<void>;
}) {
  const t = useTranslations("app");
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();
  const percent = Math.round((usage.used / usage.window) * 100);
  return (
    <MotionRoot reducedMotion="always">
      <button
        type="button"
        className="tool tabular-nums aria-expanded:bg-hover"
        ref={button}
        aria-haspopup="dialog"
        aria-controls={open ? id : undefined}
        aria-expanded={open}
        title={t("usage.title")}
        aria-label={t("usage.current", { percent })}
        onClick={() => setOpen(!open)}
      >
        <Gauge /> <span className="max-[540px]:hidden">{percent}%</span>
      </button>
      {open && (
        <Popover
          open
          unstyled
          anchor={button}
          id={id}
          aria-label={t("usage.title")}
          onClose={() => setOpen(false)}
          side="bottom"
          align="end"
          width="min(19.5rem, 100vw - 1.5rem)"
          className="max-h-[var(--available-height)] overflow-y-auto rounded-2xl border border-line bg-surface p-3.5 text-sm text-ink shadow-lg"
        >
          <div className="mb-4 flex items-center gap-2">
            <KipivoIcon size={26} className="shrink-0" />
            <div className="min-w-0">
              <h2 className="truncate font-medium">{model.name}</h2>
              <p className="truncate text-xs text-secondary">
                {model.provider} · {t("providers.builtin")}
              </p>
            </div>
          </div>
          <UsageReadout
            usage={usage}
            action={
              <button
                type="button"
                disabled={disabled || !usage.canCompact}
                className="tool -mr-2 text-accent disabled:opacity-50"
                onClick={() => {
                  setOpen(false);
                  button.current?.focus();
                  void compact();
                }}
              >
                {t("usage.compact")}
              </button>
            }
          />
          <p className="mt-2.5 text-xs/5 text-secondary">{t("usage.hint")}</p>
        </Popover>
      )}
    </MotionRoot>
  );
}
