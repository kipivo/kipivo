import type { ComponentProps, ReactNode } from "react";
import { cn } from "../lib/utils";

export function ComposerShell({
  floating,
  tray,
  surfaceClassName,
  trayClassName,
  className,
  children,
  ...props
}: ComponentProps<"form"> & {
  floating?: ReactNode;
  tray?: ReactNode;
  surfaceClassName?: string;
  trayClassName?: string;
}) {
  return (
    <form
      {...props}
      className={cn(
        "@container relative mx-auto w-full max-w-2xl rounded-[18px] border border-border/85 bg-muted/65 p-1 transition-colors focus-within:border-ring/55",
        className,
      )}
    >
      {floating}
      <div
        className={cn(
          "grid w-full gap-2 rounded-panel border border-border/75 bg-card px-2.5 pt-2 pb-2 shadow-xs sm:px-3",
          surfaceClassName,
        )}
      >
        {children}
      </div>
      {tray && (
        <div
          className={cn(
            "flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 px-2.5 pt-1.5 pb-1 text-xs text-muted-foreground",
            trayClassName,
          )}
        >
          {tray}
        </div>
      )}
    </form>
  );
}
