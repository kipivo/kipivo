import { Select as BaseSelect } from "@base-ui/react/select";
import { ArrowDown01Icon, Tick02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useId } from "react";
import { useOverlayContainer } from "./overlay-container";
import { cn } from "../lib/utils";
import { disabled, field, focus, sizes, type Size } from "./control-styles";

type SelectProps<Value extends string> = Pick<
  BaseSelect.Trigger.Props,
  "aria-label" | "aria-labelledby" | "aria-describedby" | "title"
> & {
  id?: string;
  label?: string;
  items: readonly { value: Value; label: string; lang?: string }[];
  value?: NoInfer<Value> | null;
  defaultValue?: NoInfer<Value>;
  onValueChange?: (value: Value) => void;
  disabled?: boolean;
  name?: string;
  size?: Size;
  className?: string;
  placeholder?: string;
};

export function Select<Value extends string>({
  id,
  label,
  items,
  value,
  defaultValue,
  onValueChange,
  name,
  disabled: isDisabled,
  size = "md",
  className,
  placeholder,
  ...triggerProps
}: SelectProps<Value>) {
  const container = useOverlayContainer();
  const generatedId = useId();
  const triggerId = id ?? generatedId;
  const select = (
    <BaseSelect.Root<Value>
      id={triggerId}
      items={items.map((item) => ({
        value: item.value,
        label: item.lang ? <span lang={item.lang}>{item.label}</span> : item.label,
      }))}
      value={value}
      defaultValue={defaultValue}
      onValueChange={(next) => {
        if (next !== null) onValueChange?.(next);
      }}
      name={name}
      disabled={isDisabled}
    >
      <BaseSelect.Trigger
        data-slot="select-trigger"
        className={cn(
          "flex w-full min-w-0 items-center justify-between gap-2 text-left text-sm",
          sizes[size],
          field,
          focus,
          disabled,
          className,
        )}
        {...triggerProps}
      >
        <BaseSelect.Value className="truncate" placeholder={placeholder} />
        <BaseSelect.Icon className="shrink-0 text-muted-foreground" aria-hidden="true">
          <HugeiconsIcon icon={ArrowDown01Icon} size={16} />
        </BaseSelect.Icon>
      </BaseSelect.Trigger>
      <BaseSelect.Portal container={container}>
        <BaseSelect.Positioner
          sideOffset={5}
          alignItemWithTrigger={false}
          collisionPadding={8}
          className="z-50"
        >
          <BaseSelect.Popup className="max-h-(--available-height) max-w-(--available-width) min-w-[min(var(--anchor-width),var(--available-width))] origin-(--transform-origin) overflow-auto rounded-control border border-border bg-popover p-1 text-sm text-popover-foreground shadow-float motion-safe:transition-[opacity,scale] motion-safe:duration-150 data-ending-style:scale-[.98] data-ending-style:opacity-0 data-starting-style:scale-[.98] data-starting-style:opacity-0">
            <BaseSelect.List>
              {items.map((item) => (
                <BaseSelect.Item
                  key={item.value}
                  value={item.value}
                  lang={item.lang}
                  className="grid min-h-control-sm cursor-default grid-cols-[1rem_minmax(0,1fr)] items-center gap-1.5 rounded-control px-2 py-1.5 data-highlighted:bg-accent data-highlighted:text-accent-foreground"
                >
                  <BaseSelect.ItemIndicator aria-hidden="true">
                    <HugeiconsIcon icon={Tick02Icon} size={16} />
                  </BaseSelect.ItemIndicator>
                  <BaseSelect.ItemText className="col-start-2 row-start-1 wrap-anywhere">
                    {item.label}
                  </BaseSelect.ItemText>
                </BaseSelect.Item>
              ))}
            </BaseSelect.List>
          </BaseSelect.Popup>
        </BaseSelect.Positioner>
      </BaseSelect.Portal>
    </BaseSelect.Root>
  );
  return label ? (
    <div className="grid min-w-0 gap-1.5">
      <label htmlFor={triggerId} className="text-xs font-semibold text-muted-foreground">
        {label}
      </label>
      {select}
    </div>
  ) : (
    select
  );
}
