import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";
import { cn } from "../lib/utils";

const badgeVariants = cva(
  "inline-flex max-w-full items-center gap-1.5 rounded-full px-2 py-1 text-xs leading-none font-semibold",
  {
    variants: {
      tone: {
        neutral: "bg-raised text-muted-foreground",
        info: "bg-accent-soft text-info",
        positive: "bg-positive-soft text-positive",
        warning: "bg-warning-soft text-warning",
        danger: "bg-danger-soft text-danger",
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
