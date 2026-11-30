import { Separator as BaseSeparator } from "@base-ui/react/separator";
import { cn } from "../lib/utils";

export function Separator({ className, ...props }: BaseSeparator.Props) {
  return (
    <BaseSeparator
      data-slot="separator"
      className={(state) =>
        cn(
          "kip-separator shrink-0 data-horizontal:h-px data-horizontal:w-full data-vertical:w-px data-vertical:self-stretch",
          typeof className === "function" ? className(state) : className,
        )
      }
      {...props}
    />
  );
}
