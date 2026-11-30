import { Menu } from "@base-ui/react/menu";
import { cn } from "../lib/utils";
import { Separator } from "./separator";

export const DropdownMenu = Menu.Root;
export const DropdownMenuTrigger = Menu.Trigger;
export const DropdownMenuGroup = Menu.Group;
export const DropdownMenuRadioGroup = Menu.RadioGroup;
export const DropdownMenuSeparator = Separator;

type DropdownMenuContentProps = Menu.Popup.Props &
  Pick<Menu.Positioner.Props, "side" | "sideOffset" | "align" | "alignOffset">;

const itemClasses =
  "kip-menu-item relative flex min-h-control-sm cursor-default items-center gap-2 rounded-control px-2 text-sm outline-none select-none data-disabled:opacity-55";

export function DropdownMenuContent({
  side = "bottom",
  sideOffset = 6,
  align = "start",
  alignOffset,
  className,
  ...props
}: DropdownMenuContentProps) {
  return (
    <Menu.Portal>
      <Menu.Positioner
        ref={trackMenuHighlight}
        className="z-50"
        side={side}
        sideOffset={sideOffset}
        align={align}
        alignOffset={alignOffset}
        collisionPadding={8}
      >
        <Menu.Popup
          data-slot="dropdown-menu-content"
          className={(state) =>
            cn(
              "kip-overlay kip-menu-popup max-h-(--available-height) max-w-(--available-width) min-w-[min(10rem,var(--available-width))] overflow-auto p-1",
              typeof className === "function" ? className(state) : className,
            )
          }
          {...props}
        />
      </Menu.Positioner>
    </Menu.Portal>
  );
}

export function DropdownMenuLabel({ className, ...props }: Menu.GroupLabel.Props) {
  return (
    <Menu.GroupLabel
      data-slot="dropdown-menu-label"
      className={(state) =>
        cn(
          "px-2 py-1.5 text-xs font-medium text-muted-foreground",
          typeof className === "function" ? className(state) : className,
        )
      }
      {...props}
    />
  );
}

export function DropdownMenuItem({ className, ...props }: Menu.Item.Props) {
  return (
    <Menu.Item
      data-slot="dropdown-menu-item"
      className={(state) =>
        cn(itemClasses, typeof className === "function" ? className(state) : className)
      }
      {...props}
    />
  );
}

export function DropdownMenuCheckboxItem({
  className,
  children,
  ...props
}: Menu.CheckboxItem.Props) {
  return (
    <Menu.CheckboxItem
      data-slot="dropdown-menu-checkbox-item"
      className={(state) =>
        cn(itemClasses, "pl-7", typeof className === "function" ? className(state) : className)
      }
      {...props}
    >
      <Menu.CheckboxItemIndicator
        aria-hidden
        className="absolute left-2 flex size-3 justify-center"
      >
        <span className="h-2.5 w-1.5 rotate-45 border-r-2 border-b-2" />
      </Menu.CheckboxItemIndicator>
      {children}
    </Menu.CheckboxItem>
  );
}

export function DropdownMenuRadioItem({ className, children, ...props }: Menu.RadioItem.Props) {
  return (
    <Menu.RadioItem
      data-slot="dropdown-menu-radio-item"
      className={(state) =>
        cn(itemClasses, "pl-7", typeof className === "function" ? className(state) : className)
      }
      {...props}
    >
      <Menu.RadioItemIndicator
        aria-hidden
        className="absolute left-2 grid size-3 place-items-center"
      >
        <span className="size-2 rounded-full bg-current" />
      </Menu.RadioItemIndicator>
      {children}
    </Menu.RadioItem>
  );
}

// Follow Base UI's single highlighted item without taking over pointer or keyboard events.
function trackMenuHighlight(positioner: HTMLDivElement | null) {
  const popup = positioner?.querySelector<HTMLElement>(".kip-menu-popup");
  if (!popup) return;
  const motion = window.matchMedia("(prefers-reduced-motion: no-preference)");
  let frame = 0;

  const schedule = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      const item = popup.querySelector<HTMLElement>(".kip-menu-item[data-highlighted]");
      if (!item || !motion.matches) {
        popup.removeAttribute("data-kip-glow");
        return;
      }
      const bounds = popup.getBoundingClientRect();
      const row = item.getBoundingClientRect();
      if (!popup.offsetHeight || !bounds.height) return;
      const scale = bounds.height / popup.offsetHeight;
      const y = (row.top - bounds.top) / scale + popup.scrollTop - popup.clientTop;
      popup.style.setProperty("--kip-menu-glow-y", `${y}px`);
      popup.style.setProperty("--kip-menu-glow-height", `${item.offsetHeight}px`);
      popup.setAttribute("data-kip-glow", "");
    });
  };

  const highlights = new MutationObserver(schedule);
  highlights.observe(popup, {
    subtree: true,
    childList: true,
    attributeFilter: ["data-highlighted"],
  });
  const resize = new ResizeObserver(schedule);
  resize.observe(popup);
  motion.addEventListener("change", schedule);
  schedule();
  return () => {
    cancelAnimationFrame(frame);
    highlights.disconnect();
    resize.disconnect();
    motion.removeEventListener("change", schedule);
    popup.removeAttribute("data-kip-glow");
  };
}
