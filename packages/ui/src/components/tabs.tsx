import { Tabs as BaseTabs } from "@base-ui/react/tabs";
import type { ComponentProps } from "react";
import { cn } from "../lib/utils";
import { focus } from "./control-styles";

export const Tabs = {
  Root: BaseTabs.Root,
  List: ({
    className = "",
    children,
    ...props
  }: ComponentProps<"div"> & { loopFocus?: boolean }) => (
    <BaseTabs.List
      {...props}
      className={cn("relative flex min-w-0 flex-wrap gap-1 border-be border-border", className)}
    >
      {children}
      {!props.dangerouslySetInnerHTML && (
        <BaseTabs.Indicator
          aria-hidden
          className={cn(
            "kip-tabs-indicator pointer-events-none absolute top-0 left-0 h-0.5 w-[var(--active-tab-width,0px)] rounded-full bg-primary",
            "translate-x-[var(--active-tab-left,0px)] translate-y-[calc(var(--active-tab-top,0px)+var(--active-tab-height,0px)-2px)]",
            "motion-safe:transition-[translate,width] motion-safe:duration-180 motion-safe:ease-overlay",
          )}
        />
      )}
    </BaseTabs.List>
  ),
  Tab: ({ className = "", ...props }: BaseTabs.Tab.Props) => (
    <BaseTabs.Tab
      {...props}
      className={(state) =>
        cn(
          "h-control-md rounded-t-control px-3 text-sm font-semibold",
          "bg-[color:var(--kip-tab-active-bg,var(--kip-tab-hover-bg,transparent))] text-[color:var(--kip-tab-fg,var(--muted-foreground))]",
          "hover:not-data-disabled:[--kip-tab-hover-bg:var(--muted)] data-active:[--kip-tab-active-bg:var(--accent)] data-active:[--kip-tab-fg:var(--primary)]",
          focus,
          typeof className === "function" ? className(state) : className,
        )
      }
    />
  ),
  Panel: BaseTabs.Panel,
};
