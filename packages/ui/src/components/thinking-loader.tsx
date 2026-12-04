import { CheckmarkCircle02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "../lib/utils";
import { AnimatePresence, easeOut, m, useReducedMotion } from "../motion";

const RAYS = [0, 1, 2, 3, 4, 5, 6, 7] as const;

const loaderVariants = cva("inline-flex max-w-full items-center font-medium select-none", {
  variants: {
    variant: {
      pill: "rounded-full border border-border/80 bg-card text-foreground shadow-xs",
      plain: "text-muted-foreground",
    },
    size: {
      sm: "gap-1.5 text-xs",
      md: "gap-2 text-sm",
    },
  },
  compoundVariants: [
    { variant: "pill", size: "sm", className: "px-3 py-1" },
    { variant: "pill", size: "md", className: "px-3.5 py-1.5" },
  ],
  defaultVariants: {
    variant: "pill",
    size: "md",
  },
});

function formatElapsed(seconds: number) {
  const safe = Math.max(0, Math.floor(seconds));
  if (safe < 60) return `${safe}s`;
  const minutes = Math.floor(safe / 60);
  if (minutes < 60) return `${minutes}m ${safe % 60}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${String(minutes % 60).padStart(2, "0")}m`;
}

export function ThinkingLoader({
  label,
  done = false,
  elapsedSeconds,
  variant = "pill",
  size = "md",
  className,
}: {
  label: string;
  done?: boolean;
  elapsedSeconds?: number;
  variant?: NonNullable<VariantProps<typeof loaderVariants>["variant"]>;
  size?: NonNullable<VariantProps<typeof loaderVariants>["size"]>;
  className?: string;
}) {
  const reduced = useReducedMotion();
  const iconSize = size === "sm" ? 14 : 16;

  return (
    <span
      role="status"
      aria-live="polite"
      className={cn(loaderVariants({ variant, size }), className)}
    >
      {done ? (
        <HugeiconsIcon
          icon={CheckmarkCircle02Icon}
          size={iconSize}
          aria-hidden
          className="shrink-0 text-success"
        />
      ) : (
        <svg
          width={iconSize}
          height={iconSize}
          viewBox="0 0 16 16"
          aria-hidden
          className={cn("shrink-0", variant === "plain" ? "text-info" : "text-muted-foreground")}
        >
          {RAYS.map((ray) => (
            <rect
              key={ray}
              x="7.25"
              y="1.5"
              width="1.5"
              height="3.6"
              rx="0.75"
              fill="currentColor"
              transform={`rotate(${ray * 45} 8 8)`}
              className="motion-safe:animate-spinner-ray"
              style={
                reduced
                  ? { opacity: 0.25 + (ray / RAYS.length) * 0.75 }
                  : { animationDelay: `${-((1 - ray / RAYS.length) * 0.9).toFixed(3)}s` }
              }
            />
          ))}
        </svg>
      )}
      <span className="sr-only">
        {elapsedSeconds !== undefined ? `${label} ${formatElapsed(elapsedSeconds)}` : label}
      </span>
      <span aria-hidden className="relative min-w-0 truncate">
        <AnimatePresence mode="popLayout" initial={false}>
          <m.span
            key={label}
            initial={reduced ? { opacity: 1 } : { opacity: 0, y: 3 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduced ? { opacity: 0 } : { opacity: 0, y: -3 }}
            transition={{ duration: reduced ? 0 : 0.16, ease: easeOut }}
            className="inline-block max-w-full truncate align-bottom"
          >
            {label}
          </m.span>
        </AnimatePresence>
      </span>
      {elapsedSeconds !== undefined && (
        <span aria-hidden className="shrink-0 text-muted-foreground tabular-nums">
          {formatElapsed(elapsedSeconds)}
        </span>
      )}
    </span>
  );
}
