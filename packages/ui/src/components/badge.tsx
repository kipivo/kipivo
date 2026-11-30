import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";
import { cn } from "../lib/utils";

const badgeVariants = cva(
  [
    "inline-flex max-w-full items-center gap-1.5 rounded-control px-2 py-1 text-xs leading-none font-semibold",
    "shadow-[inset_0_0_0_1px_color-mix(in_srgb,currentColor_14%,transparent)]",
  ],
  {
    variants: {
      tone: {
        neutral: "bg-raised text-muted-foreground",
        info: "bg-accent-soft text-primary",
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
  ...props
}: ComponentProps<"span"> & { tone?: NonNullable<VariantProps<typeof badgeVariants>["tone"]> }) {
  return <span {...props} className={cn(badgeVariants({ tone }), className)} />;
}
