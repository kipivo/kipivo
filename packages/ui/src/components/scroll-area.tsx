import { ScrollArea as BaseScrollArea } from "@base-ui/react/scroll-area";
import type { ReactNode, Ref, UIEventHandler } from "react";
import { cn } from "../lib/utils";
import { focus } from "./control-styles";

export function ScrollArea({
  children,
  label,
  className = "",
  orientation = "both",
  viewportRef,
  onViewportScroll,
}: {
  children: ReactNode;
  label: string;
  className?: string;
  orientation?: "both" | "vertical";
  viewportRef?: Ref<HTMLDivElement>;
  onViewportScroll?: UIEventHandler<HTMLDivElement>;
}) {
  const verticalOnly = orientation === "vertical";
  return (
    <BaseScrollArea.Root className="w-full max-w-full min-w-0 overflow-hidden">
      <BaseScrollArea.Viewport
        ref={viewportRef}
        onScroll={onViewportScroll}
        aria-label={label}
        role="region"
        tabIndex={0}
        className={cn(
          "w-full max-w-full overscroll-contain",
          verticalOnly && "overflow-x-hidden",
          focus,
          className,
        )}
      >
        <BaseScrollArea.Content
          style={verticalOnly ? { minWidth: 0 } : undefined}
          className={verticalOnly ? "w-full min-w-0" : undefined}
        >
          {children}
        </BaseScrollArea.Content>
      </BaseScrollArea.Viewport>
      <BaseScrollArea.Scrollbar
        orientation="vertical"
        className="m-1 flex w-1.5 overflow-hidden rounded-full bg-border/50"
      >
        <BaseScrollArea.Thumb className="w-full rounded-full bg-muted-foreground" />
      </BaseScrollArea.Scrollbar>
      {!verticalOnly && (
        <>
          <BaseScrollArea.Scrollbar
            orientation="horizontal"
            className="m-1 flex h-1.5 overflow-hidden rounded-full bg-border/50"
          >
            <BaseScrollArea.Thumb className="h-full rounded-full bg-muted-foreground" />
          </BaseScrollArea.Scrollbar>
          <BaseScrollArea.Corner />
        </>
      )}
    </BaseScrollArea.Root>
  );
}
