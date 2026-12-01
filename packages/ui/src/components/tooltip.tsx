import { Tooltip as BaseTooltip } from "@base-ui/react/tooltip";
import { useId, useState, type ReactNode } from "react";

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
            className="rounded-control bg-foreground px-2 py-1 text-xs text-card"
          >
            {children}
          </BaseTooltip.Popup>
        </BaseTooltip.Positioner>
      </BaseTooltip.Portal>
    </BaseTooltip.Root>
  );
}
export const TooltipProvider = BaseTooltip.Provider;
