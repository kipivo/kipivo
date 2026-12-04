import { Collapsible } from "@base-ui/react/collapsible";
import { ArrowDown01Icon, CheckmarkCircle02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect, useState, type ReactNode } from "react";
import { cn } from "../lib/utils";
import { focus } from "./control-styles";

const MATRIX_DELAYS = [0, 120, 240, 120, 240, 360, 240, 360, 480] as const;

type ThinkingStateSource = {
  label: string;
  icon?: ReactNode;
  href?: string;
};

type ThinkingStateStep = {
  id: string;
  label: string;
  status?: "pending" | "active" | "done" | "error";
  sources?: readonly ThinkingStateSource[];
};

function formatDuration(seconds: number) {
  const safe = Math.max(0, Math.floor(seconds));
  if (safe < 60) return `${safe}s`;
  const minutes = Math.floor(safe / 60);
  if (minutes < 60) return `${minutes}m ${safe % 60}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${String(minutes % 60).padStart(2, "0")}m`;
}

function ElapsedClock({ since }: { since: number }) {
  const [seconds, setSeconds] = useState(() =>
    Math.max(0, Math.floor((Date.now() - since) / 1000)),
  );
  useEffect(() => {
    const update = () => setSeconds(Math.max(0, Math.floor((Date.now() - since) / 1000)));
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [since]);
  return <span className="tabular-nums text-muted-foreground/85">{formatDuration(seconds)}</span>;
}

export function ThinkingState({
  title,
  active = false,
  startedAt,
  badge,
  open,
  defaultOpen = false,
  instant = false,
  onOpenChange,
  steps,
  children,
  className,
}: {
  title: ReactNode;
  active?: boolean;
  startedAt?: number;
  badge?: ReactNode;
  open?: boolean;
  defaultOpen?: boolean;
  instant?: boolean;
  onOpenChange?: (open: boolean) => void;
  steps?: readonly ThinkingStateStep[];
  children?: ReactNode;
  className?: string;
}) {
  return (
    <Collapsible.Root
      open={open}
      defaultOpen={defaultOpen}
      onOpenChange={onOpenChange}
      className={cn("min-w-0", className)}
    >
      <Collapsible.Trigger
        className={cn(
          "group flex w-full cursor-pointer items-center gap-2 rounded-control px-2 py-1.5 text-left text-xs font-medium text-muted-foreground select-none hover:bg-muted/80 hover:text-foreground",
          focus,
        )}
      >
        {active ? (
          <span
            aria-hidden
            className="grid size-3.5 shrink-0 grid-cols-3 place-items-center gap-[2px] text-info"
          >
            {MATRIX_DELAYS.map((delay, index) => (
              <span
                key={index}
                className="size-[3px] rounded-full bg-current motion-safe:animate-thinking-dot"
                style={{ animationDelay: `${delay}ms` }}
              />
            ))}
          </span>
        ) : (
          <HugeiconsIcon
            icon={CheckmarkCircle02Icon}
            size={14}
            aria-hidden
            className="shrink-0 text-muted-foreground"
          />
        )}
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
          <span className={cn("truncate", active && "text-foreground")}>{title}</span>
          {active && startedAt !== undefined && <ElapsedClock since={startedAt} />}
          {badge}
        </span>
        <HugeiconsIcon
          icon={ArrowDown01Icon}
          size={14}
          aria-hidden
          className="shrink-0 text-muted-foreground -rotate-90 motion-safe:transition-transform motion-safe:duration-180 group-data-panel-open:rotate-0"
        />
      </Collapsible.Trigger>
      <Collapsible.Panel
        hiddenUntilFound
        className={cn(
          "overflow-hidden",
          !instant &&
            "h-(--collapsible-panel-height) motion-safe:transition-[height,opacity] motion-safe:duration-180 motion-safe:ease-out data-starting-style:h-0 data-starting-style:opacity-0 data-ending-style:h-0 data-ending-style:opacity-0",
        )}
      >
        <div className="ms-[15px] grid gap-2 border-s border-border/80 ps-3.5 pt-1.5 pb-1">
          {steps && steps.length > 0 && (
            <ol className="grid gap-2">
              {steps.map((step) => (
                <li key={step.id} className="grid gap-1.5 text-xs">
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      aria-hidden
                      className={cn(
                        "size-1.5 shrink-0 rounded-full",
                        step.status === "active"
                          ? "bg-info motion-safe:animate-status-pulse"
                          : step.status === "error"
                            ? "bg-destructive"
                            : step.status === "done"
                              ? "bg-success"
                              : "bg-border",
                      )}
                    />
                    <span
                      className={cn(
                        "min-w-0 truncate",
                        step.status === "active"
                          ? "font-medium text-foreground"
                          : step.status === "error"
                            ? "text-destructive"
                            : "text-muted-foreground",
                      )}
                    >
                      {step.label}
                    </span>
                  </div>
                  {step.sources && step.sources.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 ps-3.5">
                      {step.sources.map((source) => {
                        const pillClass =
                          "inline-flex max-w-48 items-center gap-1.5 rounded-control border border-border/80 bg-card px-2 py-0.5 text-[11px] font-medium text-foreground shadow-xs";
                        return source.href ? (
                          <a
                            key={source.label}
                            href={source.href}
                            target="_blank"
                            rel="noreferrer"
                            className={cn(pillClass, "hover:bg-muted", focus)}
                          >
                            {source.icon}
                            <span className="truncate">{source.label}</span>
                          </a>
                        ) : (
                          <span key={source.label} className={pillClass}>
                            {source.icon}
                            <span className="truncate">{source.label}</span>
                          </span>
                        );
                      })}
                    </div>
                  )}
                </li>
              ))}
            </ol>
          )}
          {children}
        </div>
      </Collapsible.Panel>
    </Collapsible.Root>
  );
}
