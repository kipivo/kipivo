import { ArrowDown01Icon, CommandLineIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useId, useState, type ReactNode } from "react";
import { cn } from "../lib/utils";
import { AnimatePresence, easeOut, m, useReducedMotion } from "../motion";
import { Badge } from "./badge";
import { focus } from "./control-styles";

export function ApprovalCardSurface({
  labelledBy,
  status,
  pending,
  children,
}: {
  labelledBy: string;
  status: ReactNode;
  pending: boolean;
  children: ReactNode;
}) {
  return (
    <article
      aria-labelledby={labelledBy}
      className={cn(
        "min-w-0 overflow-hidden rounded-panel border bg-card text-card-foreground",
        pending ? "border-warning/30" : "border-border",
      )}
    >
      {status}
      <div className="px-4 pt-1 pb-4">{children}</div>
    </article>
  );
}

export function AgentStatus({
  label,
  state,
}: {
  label: string;
  state: "running" | "waiting" | "complete" | "error" | "idle";
}) {
  const tone = {
    running: "info",
    waiting: "warning",
    complete: "positive",
    error: "danger",
    idle: "neutral",
  } as const;
  return (
    <Badge tone={tone[state]} dot pulse={state === "running"}>
      {label}
    </Badge>
  );
}

export function ToolCallCard({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const reduced = useReducedMotion();
  return (
    <div className="min-w-0 overflow-hidden rounded-control border border-border bg-muted/50">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen(!open)}
        className={cn(
          "flex min-h-9 w-full items-center gap-2.5 px-3 text-left text-sm font-medium hover:bg-muted",
          focus,
        )}
      >
        <HugeiconsIcon icon={CommandLineIcon} size={16} aria-hidden />
        <span className="min-w-0 flex-1 wrap-anywhere">{label}</span>
        <HugeiconsIcon
          icon={ArrowDown01Icon}
          size={16}
          aria-hidden
          className={cn("shrink-0 motion-safe:transition-transform", open && "rotate-180")}
        />
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <m.div
            id={panelId}
            className="overflow-hidden"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: reduced ? 0 : 0.15, ease: easeOut }}
          >
            <div className="border-t border-border px-3 py-2.5">{children}</div>
          </m.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export function PlanSteps({ start, children }: { start?: number; children: ReactNode }) {
  return (
    <ol
      start={start}
      className="list-decimal space-y-2.5 ps-7 marker:font-mono marker:font-semibold marker:text-info [&>li]:min-w-0 [&>li]:rounded-control [&>li]:bg-muted/70 [&>li]:px-3 [&>li]:py-2 [&>li]:wrap-anywhere"
    >
      {children}
    </ol>
  );
}

export function TraceBar({
  offset,
  width,
  duration,
  failed,
}: {
  offset: number;
  width: number;
  duration: number;
  failed: boolean;
}) {
  return (
    <div
      aria-hidden
      className="flex h-2 min-w-0 items-stretch overflow-hidden rounded-full bg-muted"
    >
      <meter min={0} max={Math.max(1, duration)} value={duration} className="sr-only" />
      <span
        className={cn(
          "rounded-full",
          width > 0 && "min-w-px",
          failed ? "bg-destructive" : "bg-info",
        )}
        style={{ marginInlineStart: `${offset}%`, width: `${width}%` }}
      />
    </div>
  );
}
