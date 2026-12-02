import { ArrowDown01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useState, type ReactNode, type Ref, type ToggleEventHandler } from "react";
import { cn } from "../lib/utils";
import { focus } from "./control-styles";

export function Disclosure({
  ref,
  summary,
  summaryId,
  summaryClassName,
  className,
  open,
  defaultOpen,
  onToggle,
  children,
}: {
  ref?: Ref<HTMLDetailsElement>;
  summary: ReactNode;
  summaryId?: string;
  summaryClassName?: string;
  className?: string;
  open?: boolean;
  defaultOpen?: boolean;
  onToggle?: ToggleEventHandler<HTMLDetailsElement>;
  children: ReactNode;
}) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(Boolean(defaultOpen));
  const controlled = open !== undefined;
  return (
    <details
      ref={ref}
      open={controlled ? open : uncontrolledOpen}
      onToggle={(event) => {
        if (event.currentTarget === event.target) {
          if (!controlled) setUncontrolledOpen(event.currentTarget.open);
          onToggle?.(event);
        }
      }}
      className={cn("group min-w-0", className)}
    >
      <summary
        id={summaryId}
        className={cn(
          "flex cursor-pointer list-none items-center gap-2 rounded-control select-none [&::-webkit-details-marker]:hidden",
          focus,
          summaryClassName,
        )}
      >
        <HugeiconsIcon
          icon={ArrowDown01Icon}
          size={15}
          aria-hidden
          className="shrink-0 text-muted-foreground -rotate-90 motion-safe:transition-transform group-open:rotate-0"
        />
        <span className="min-w-0 flex-1">{summary}</span>
      </summary>
      {children}
    </details>
  );
}
