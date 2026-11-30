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
    <BaseScrollArea.Root className="min-w-0">
      <BaseScrollArea.Viewport
        aria-label={label}
        role="region"
        tabIndex={0}
        className={cn("overscroll-contain", focus, className)}
      >
        <BaseScrollArea.Content>{children}</BaseScrollArea.Content>
      </BaseScrollArea.Viewport>
      <BaseScrollArea.Scrollbar orientation="vertical" className="kip-scrollbar m-1 flex w-1.5">
        <BaseScrollArea.Thumb className="kip-scrollbar-thumb w-full" />
      </BaseScrollArea.Scrollbar>
      <BaseScrollArea.Scrollbar orientation="horizontal" className="kip-scrollbar m-1 flex h-1.5">
        <BaseScrollArea.Thumb className="kip-scrollbar-thumb h-full" />
      </BaseScrollArea.Scrollbar>
      <BaseScrollArea.Corner />
    </BaseScrollArea.Root>
  );
}
