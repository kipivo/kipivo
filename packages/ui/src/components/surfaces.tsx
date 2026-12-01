import type { ComponentProps, ReactNode } from "react";
import { cn } from "../lib/utils";

export function Card({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      {...props}
      className={cn(
        "min-w-0 rounded-panel border border-border bg-card text-foreground shadow-card",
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
    <div className="grid justify-items-center gap-2 rounded-panel border border-dashed border-border px-5 py-10 text-center">
      <p className="text-sm font-semibold text-foreground">{title}</p>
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
      className={cn("rounded-control bg-muted motion-safe:animate-pulse", className)}
    />
  );
}
