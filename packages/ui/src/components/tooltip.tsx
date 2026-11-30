import { Tooltip as BaseTooltip } from "@base-ui/react/tooltip";
import { useId, useState, type ReactNode } from "react";
import { cn } from "../lib/utils";
import { anchoredMotion } from "./overlay-styles";

export function Tooltip({
  trigger,
  children,
}: {
  trigger: BaseTooltip.Trigger.Props["render"];
  children: ReactNode;
}) {
  const tooltipId = useId();
  const [open, setOpen] = useState(false);
  return (
    <BaseTooltip.Root onOpenChange={setOpen}>
      <BaseTooltip.Trigger render={trigger} aria-describedby={open ? tooltipId : undefined} />
      <BaseTooltip.Portal>
        <BaseTooltip.Positioner sideOffset={5} className="z-50">
          <BaseTooltip.Popup
            id={tooltipId}
            role="tooltip"
            className={cn(
              "rounded-control bg-foreground px-2 py-1 text-xs text-card shadow-[0_4px_12px_-5px_rgb(0_0_0/35%)] [--kip-overlay-scale:1]",
              anchoredMotion,
            )}
          >
            {children}
          </BaseTooltip.Popup>
        </BaseTooltip.Positioner>
      </BaseTooltip.Portal>
    </BaseTooltip.Root>
  );
}
export const TooltipProvider = BaseTooltip.Provider;
