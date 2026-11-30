import { Popover as BasePopover } from "@base-ui/react/popover";
import { cn } from "../lib/utils";
import { anchoredMotion, overlaySurface } from "./overlay-styles";

export const Popover = BasePopover.Root;
export const PopoverTrigger = BasePopover.Trigger;
export const PopoverTitle = BasePopover.Title;
export const PopoverDescription = BasePopover.Description;
export const PopoverClose = BasePopover.Close;

type PopoverContentProps = BasePopover.Popup.Props &
  Pick<BasePopover.Positioner.Props, "side" | "sideOffset" | "align" | "alignOffset">;

export function PopoverContent({
  side = "bottom",
  sideOffset = 6,
  align = "center",
  alignOffset,
  className,
  ...props
}: PopoverContentProps) {
  return (
    <BasePopover.Portal>
      <BasePopover.Positioner
        className="z-50"
        side={side}
        sideOffset={sideOffset}
        align={align}
        alignOffset={alignOffset}
        collisionPadding={8}
      >
        <BasePopover.Popup
          data-slot="popover-content"
          className={(state) =>
            cn(
              "max-h-(--available-height) w-64 max-w-(--available-width) overflow-auto p-4 text-sm",
              overlaySurface,
              anchoredMotion,
              typeof className === "function" ? className(state) : className,
            )
          }
          {...props}
        />
      </BasePopover.Positioner>
    </BasePopover.Portal>
  );
}
