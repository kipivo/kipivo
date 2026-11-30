import { ScrollArea as BaseScrollArea } from "@base-ui/react/scroll-area";
import type { ReactNode } from "react";
import { cn } from "../lib/utils";
import { focus } from "./control-styles";

const scrollbar = "group/scrollbar m-1 flex rounded-full bg-border/50";
const thumb = [
  "rounded-[inherit] bg-[color:color-mix(in_srgb,var(--muted-foreground)_70%,var(--border))]",
  "transition-colors duration-120 ease-out group-hover/scrollbar:bg-muted-foreground group-active/scrollbar:bg-muted-foreground",
].join(" ");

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
      <BaseScrollArea.Scrollbar orientation="vertical" className={`${scrollbar} w-1.5`}>
        <BaseScrollArea.Thumb className={`${thumb} w-full`} />
      </BaseScrollArea.Scrollbar>
      <BaseScrollArea.Scrollbar orientation="horizontal" className={`${scrollbar} h-1.5`}>
        <BaseScrollArea.Thumb className={`${thumb} h-full`} />
      </BaseScrollArea.Scrollbar>
      <BaseScrollArea.Corner />
    </BaseScrollArea.Root>
  );
}
