import {
  ArrowDown01Icon,
  CancelCircleIcon,
  CheckmarkCircle02Icon,
  Clock01Icon,
  CommandLineIcon,
  Wrench01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect, useId, useState, type ReactNode, type ToggleEventHandler } from "react";
import { cn } from "../lib/utils";
import { AnimatePresence, easeOut, m, useReducedMotion } from "../motion";
import { Badge } from "./badge";
import { focus } from "./control-styles";

export type ApprovalRisk = "low" | "medium" | "high";

export function ApprovalCardSurface({
  labelledBy,
  status,
  pending,
  risk = "medium",
  children,
}: {
  labelledBy: string;
  status: ReactNode;
  pending: boolean;
  risk?: ApprovalRisk;
  children: ReactNode;
}) {
  return (
    <article
      aria-labelledby={labelledBy}
      className={cn(
        "min-w-0 overflow-hidden rounded-panel border bg-card text-card-foreground",
        pending
          ? risk === "high"
            ? "border-destructive/40"
            : "border-warning/35"
          : "border-border",
      )}
    >
      <div
        className={cn(
          pending &&
            (risk === "high"
              ? "border-b border-destructive/15 bg-destructive/5"
              : "border-b border-warning/15 bg-warning-soft/35"),
        )}
      >
        {status}
      </div>
      <div className="px-4 pt-3 pb-4">{children}</div>
    </article>
  );
}

export type ApprovalDetailItem = {
  label: string;
  value: ReactNode;
  mono?: boolean;
};

export function ApprovalDetails({ items }: { items: readonly ApprovalDetailItem[] }) {
  if (!items.length) return null;
  return (
    <dl className="mt-3 grid divide-y divide-border/70 rounded-control border border-border/80 bg-muted/40 text-xs">
      {items.map(({ label, value, mono }) => (
        <div
          key={label}
          className="grid grid-cols-[minmax(0,7.5rem)_minmax(0,1fr)] items-baseline gap-x-3 px-3 py-2"
        >
          <dt className="font-medium text-muted-foreground">{label}</dt>
          <dd className={cn("min-w-0 wrap-anywhere text-foreground", mono && "font-mono")}>
            {value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function formatRemaining(ms: number) {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  return remMinutes > 0 ? `${hours}h ${remMinutes}m` : `${hours}h`;
}

export function ApprovalCountdown({
  expiresAt,
  locale,
  formatLabel,
  expiredLabel,
}: {
  expiresAt: string;
  locale?: string;
  formatLabel: (time: string) => string;
  expiredLabel: string;
}) {
  const deadline = Date.parse(expiresAt);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!Number.isFinite(deadline)) return;
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, [deadline]);
  if (!Number.isFinite(deadline)) return null;
  const remaining = deadline - now;
  const expired = remaining <= 0;
  const urgent = !expired && remaining <= 5 * 60_000;
  const critical = expired || remaining <= 60_000;
  const fullTime = new Date(deadline).toLocaleString(locale || undefined);
  return (
    <span
      title={fullTime}
      className={cn(
        "inline-flex items-center gap-1.5 font-mono text-xs tabular-nums",
        critical ? "text-destructive" : urgent ? "text-warning" : "text-muted-foreground",
      )}
    >
      <HugeiconsIcon icon={Clock01Icon} size={13} aria-hidden className="shrink-0" />
      <time dateTime={expiresAt}>
        {expired ? expiredLabel : formatLabel(formatRemaining(remaining))}
      </time>
    </span>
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

export type ToolCallStatus = "running" | "success" | "error" | "neutral";

function ToolStatusMark({ status }: { status: ToolCallStatus }) {
  if (status === "running") {
    return (
      <span
        aria-hidden
        className="size-2 shrink-0 rounded-full bg-info motion-safe:animate-status-pulse"
      />
    );
  }
  if (status === "success") {
    return (
      <HugeiconsIcon
        icon={CheckmarkCircle02Icon}
        size={15}
        aria-hidden
        className="shrink-0 text-success"
      />
    );
  }
  if (status === "error") {
    return (
      <HugeiconsIcon
        icon={CancelCircleIcon}
        size={15}
        aria-hidden
        className="shrink-0 text-destructive"
      />
    );
  }
  return (
    <HugeiconsIcon
      icon={CommandLineIcon}
      size={15}
      aria-hidden
      className="shrink-0 text-muted-foreground"
    />
  );
}

export function ToolCallCard({
  label,
  summary,
  status = "neutral",
  prefix,
  badge,
  defaultOpen = false,
  initialOpen,
  onOpenChange,
  openOnError = true,
  staticMotion = false,
  className,
  children,
}: {
  label: ReactNode;
  summary?: ReactNode;
  status?: ToolCallStatus;
  prefix?: ReactNode;
  badge?: ReactNode;
  defaultOpen?: boolean;
  initialOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  openOnError?: boolean;
  staticMotion?: boolean;
  className?: string;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(
    initialOpen ?? (defaultOpen || (openOnError && status === "error")),
  );
  const [prevStatus, setPrevStatus] = useState(status);
  if (status !== prevStatus) {
    setPrevStatus(status);
    if (openOnError && status === "error" && !open) setOpen(true);
  }
  const panelId = useId();
  const reduced = useReducedMotion();
  const hasBody = children !== undefined && children !== null && children !== false;
  const headerContent = (
    <>
      <ToolStatusMark status={status} />
      {prefix}
      <span className="min-w-0 text-sm font-medium wrap-anywhere text-foreground">{label}</span>
      {summary && (
        <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">
          {summary}
        </span>
      )}
      {!summary && <span className="flex-1" />}
      {badge}
      {hasBody && (
        <HugeiconsIcon
          icon={ArrowDown01Icon}
          size={15}
          aria-hidden
          className={cn(
            "shrink-0 text-muted-foreground motion-safe:transition-transform",
            open && "rotate-180",
          )}
        />
      )}
    </>
  );

  return (
    <div
      className={cn(
        "min-w-0 overflow-hidden rounded-control border bg-muted/50",
        status === "error" ? "border-destructive/35" : "border-border",
        className,
      )}
    >
      {hasBody ? (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          onClick={() => {
            setOpen(!open);
            onOpenChange?.(!open);
          }}
          className={cn(
            "flex min-h-9 w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-muted",
            focus,
          )}
        >
          {headerContent}
        </button>
      ) : (
        <div className="flex min-h-9 w-full items-center gap-2 px-3 py-1.5">{headerContent}</div>
      )}
      {hasBody &&
        (staticMotion ? (
          open ? (
            <div id={panelId} className="border-t border-border bg-card/60 px-3 py-2.5">
              {children}
            </div>
          ) : null
        ) : (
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
                <div className="border-t border-border bg-card/60 px-3 py-2.5">{children}</div>
              </m.div>
            )}
          </AnimatePresence>
        ))}
    </div>
  );
}

export function ToolCallGroup({
  label,
  defaultOpen = false,
  onToggle,
  children,
}: {
  label: ReactNode;
  defaultOpen?: boolean;
  onToggle?: ToggleEventHandler<HTMLDetailsElement>;
  children: ReactNode;
}) {
  return (
    <details
      open={defaultOpen}
      onToggle={onToggle}
      className="group min-w-0 overflow-hidden rounded-control border border-border bg-muted/35"
    >
      <summary
        className={cn(
          "flex min-h-9 cursor-pointer list-none items-center gap-2 px-3 py-1.5 text-sm font-medium text-muted-foreground select-none hover:bg-muted/70 hover:text-foreground [&::-webkit-details-marker]:hidden",
          focus,
        )}
      >
        <HugeiconsIcon icon={Wrench01Icon} size={15} aria-hidden className="shrink-0" />
        <span className="min-w-0 flex-1">{label}</span>
        <HugeiconsIcon
          icon={ArrowDown01Icon}
          size={15}
          aria-hidden
          className="shrink-0 motion-safe:transition-transform group-open:rotate-180"
        />
      </summary>
      <div className="border-t border-border bg-card/50 p-2">{children}</div>
    </details>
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
