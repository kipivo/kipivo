import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";
import { cn } from "../lib/utils";

const badgeVariants = cva(
  "inline-flex max-w-full items-center gap-1.5 rounded-full px-2 py-1 text-xs leading-none font-semibold tabular-nums ring-1 ring-inset",
  {
    variants: {
      tone: {
        neutral: "bg-muted text-muted-foreground ring-border/70",
        accent: "bg-accent text-accent-foreground ring-accent-foreground/15",
        info: "bg-info-soft text-info ring-info/15",
        positive: "bg-success-soft text-success ring-success/15",
        warning: "bg-warning-soft text-warning ring-warning/15",
        danger: "bg-destructive/10 text-destructive ring-destructive/15",
      },
    },
    defaultVariants: { tone: "neutral" },
  },
);

export function Badge({
  className,
  tone,
  dot = false,
  pulse = false,
  children,
  ...props
}: ComponentProps<"span"> & {
  tone?: NonNullable<VariantProps<typeof badgeVariants>["tone"]>;
  dot?: boolean;
  pulse?: boolean;
}) {
  return (
    <span {...props} className={cn(badgeVariants({ tone }), className)}>
      {(dot || pulse) && (
        <span
          aria-hidden
          className={cn(
            "size-1.5 shrink-0 rounded-full bg-current",
            pulse && "motion-safe:animate-status-pulse",
          )}
        />
      )}
      {children}
    </span>
  );
}
