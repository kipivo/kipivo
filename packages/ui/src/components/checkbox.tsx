import { Checkbox as BaseCheckbox } from "@base-ui/react/checkbox";
import { Tick02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { cn } from "../lib/utils";
import { focus } from "./control-styles";

export function Checkbox({
  className,
  ...props
}: Omit<BaseCheckbox.Root.Props, "className"> & { className?: string }) {
  return (
    <BaseCheckbox.Root
      data-slot="checkbox"
      className={cn(
        "inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-[5px] border border-input bg-card text-primary-foreground shadow-xs transition-[background-color,border-color,color] data-checked:border-primary data-checked:bg-primary data-disabled:cursor-not-allowed data-disabled:opacity-50",
        focus,
        className,
      )}
      {...props}
    >
      <BaseCheckbox.Indicator className="inline-flex items-center justify-center">
        <HugeiconsIcon icon={Tick02Icon} size={12} strokeWidth={2.5} aria-hidden />
      </BaseCheckbox.Indicator>
    </BaseCheckbox.Root>
  );
}
