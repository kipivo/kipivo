import { Tabs as BaseTabs } from "@base-ui/react/tabs";
import type { ComponentProps } from "react";
import { cn } from "../lib/utils";
import { focus } from "./control-styles";

export const Tabs = {
  Root: BaseTabs.Root,
  List: ({ className = "", ...props }: ComponentProps<"div"> & { loopFocus?: boolean }) => (
    <BaseTabs.List
      {...props}
      className={cn("flex min-w-0 flex-wrap gap-1 border-b border-line", className)}
    />
  ),
  Tab: ({ className = "", ...props }: BaseTabs.Tab.Props) => (
    <BaseTabs.Tab
      {...props}
      className={(state) =>
        cn(
          "h-control-md border-b-2 border-transparent px-3 text-sm font-semibold text-muted-foreground data-active:border-primary data-active:text-primary",
          focus,
          typeof className === "function" ? className(state) : className,
        )
      }
    />
  ),
  Panel: BaseTabs.Panel,
};
