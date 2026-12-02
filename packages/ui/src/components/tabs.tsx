import { Tabs as BaseTabs } from "@base-ui/react/tabs";
import { cn } from "../lib/utils";
import { focus } from "./control-styles";

export const Tabs = {
  Root: BaseTabs.Root,
  List: ({ className = "", ...props }: BaseTabs.List.Props) => (
    <BaseTabs.List
      {...props}
      className={(state) =>
        cn(
          "relative isolate flex min-w-0 gap-1 border-b border-border data-vertical:flex-col",
          typeof className === "function" ? className(state) : className,
        )
      }
    />
  ),
  Tab: ({ className = "", ...props }: BaseTabs.Tab.Props) => (
    <BaseTabs.Tab
      {...props}
      className={(state) =>
        cn(
          "relative inline-flex h-control-md shrink-0 items-center justify-center rounded-control px-3 text-sm font-semibold text-muted-foreground data-active:text-foreground data-vertical:justify-start",
          focus,
          typeof className === "function" ? className(state) : className,
        )
      }
    />
  ),
  Indicator: ({ className, ...props }: BaseTabs.Indicator.Props) => (
    <BaseTabs.Indicator
      {...props}
      className={(state) =>
        cn(
          "pointer-events-none absolute inset-s-0 bottom-0 h-0.5 w-(--active-tab-width) translate-x-(--active-tab-left) rounded-full bg-info motion-safe:transition-[translate,width,height,top] motion-safe:duration-180 motion-safe:ease-out",
          "data-vertical:inset-s-auto data-vertical:inset-e-0 data-vertical:top-(--active-tab-top) data-vertical:bottom-auto data-vertical:h-(--active-tab-height) data-vertical:w-0.5 data-vertical:translate-x-0",
          typeof className === "function" ? className(state) : className,
        )
      }
    />
  ),
  Panel: BaseTabs.Panel,
};
