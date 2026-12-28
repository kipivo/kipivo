import { cn } from "@voidmix/ui";
import type { ReactNode } from "react";

export type StatusBannerTone = "info" | "success" | "warning" | "error";

export interface StatusBannerProps {
  tone?: StatusBannerTone;
  children: ReactNode;
  action?: ReactNode;
  className?: string;
}

const toneClasses: Record<StatusBannerTone, string> = {
  info: "border-line bg-surface text-secondary",
  success: "border-emerald-500/25 bg-emerald-500/8 text-ink",
  warning: "border-amber-500/30 bg-amber-500/8 text-ink",
  error: "border-destructive/30 bg-destructive/8 text-destructive",
};

const dotClasses: Record<StatusBannerTone, string> = {
  info: "bg-secondary/70",
  success: "bg-emerald-500",
  warning: "bg-amber-500",
  error: "bg-destructive",
};

export function StatusBanner({ tone = "info", children, action, className }: StatusBannerProps) {
  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      className={cn(
        "flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-sm leading-relaxed",
        toneClasses[tone],
        className,
      )}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        <span
          aria-hidden="true"
          className={cn("size-1.5 shrink-0 rounded-full", dotClasses[tone])}
        />
        <span className="min-w-0 flex-1 wrap-anywhere">{children}</span>
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}
