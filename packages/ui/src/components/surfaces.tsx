import type { ComponentProps, ReactNode } from "react";
import { cn } from "../lib/utils";

export function Card({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      {...props}
      className={cn(
        "min-w-0 rounded-panel border border-line bg-panel text-ink shadow-card",
        className,
      )}
    />
  );
}

export function EmptyState({
  title,
  children,
  action,
}: {
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="grid justify-items-center gap-2 rounded-panel border border-dashed border-line px-5 py-10 text-center">
      <p className="text-sm font-semibold text-ink">{title}</p>
      {children && <div className="max-w-sm text-sm text-muted-foreground">{children}</div>}
      {action}
    </div>
  );
}

export function Skeleton({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      {...props}
      aria-hidden
      className={cn("rounded-control bg-raised motion-safe:animate-pulse", className)}
    />
  );
}
