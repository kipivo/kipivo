import { ScrollArea as BaseScrollArea } from "@base-ui/react/scroll-area";
import type { ReactNode } from "react";
import { cn } from "../lib/utils";
import { focus } from "./control-styles";

export function ScrollArea({
  children,
  label,
  className = "",
}: {
  children: ReactNode;
  label: string;
  className?: string;
}) {
  return (
    <BaseScrollArea.Root className="min-w-0 overflow-hidden">
      <BaseScrollArea.Viewport
        aria-label={label}
        role="region"
        tabIndex={0}
        className={cn("overscroll-contain", focus, className)}
      >
        <BaseScrollArea.Content>{children}</BaseScrollArea.Content>
      </BaseScrollArea.Viewport>
      <BaseScrollArea.Scrollbar
        orientation="vertical"
        className="m-1 flex w-1.5 overflow-hidden rounded-full bg-border/50"
      >
        <BaseScrollArea.Thumb className="w-full rounded-full bg-muted-foreground" />
      </BaseScrollArea.Scrollbar>
      <BaseScrollArea.Scrollbar
        orientation="horizontal"
        className="m-1 flex h-1.5 overflow-hidden rounded-full bg-border/50"
      >
        <BaseScrollArea.Thumb className="h-full rounded-full bg-muted-foreground" />
      </BaseScrollArea.Scrollbar>
      <BaseScrollArea.Corner />
    </BaseScrollArea.Root>
  );
}
