import { Select as BaseSelect } from "@base-ui/react/select";
import { useId } from "react";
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
          <svg viewBox="0 0 16 16" fill="none" className="size-4">
            <path d="m4 6 4 4 4-4" stroke="currentColor" strokeLinecap="round" />
          </svg>
        </BaseSelect.Icon>
      </BaseSelect.Trigger>
      <BaseSelect.Portal>
        <BaseSelect.Positioner
          sideOffset={5}
          alignItemWithTrigger={false}
          collisionPadding={8}
          className="z-50"
        >
          <BaseSelect.Popup className="max-h-(--available-height) max-w-(--available-width) min-w-[min(var(--anchor-width),var(--available-width))] overflow-auto rounded-control border border-line bg-panel p-1 text-sm text-ink shadow-float">
            <BaseSelect.List>
              {items.map((item) => (
                <BaseSelect.Item
                  key={item.value}
                  value={item.value}
                  lang={item.lang}
                  className="grid min-h-control-sm cursor-default grid-cols-[1rem_minmax(0,1fr)] items-center gap-1.5 rounded-control px-2 py-1.5 data-highlighted:bg-accent-soft data-highlighted:text-primary"
                >
                  <BaseSelect.ItemIndicator aria-hidden="true">
                    <svg viewBox="0 0 16 16" fill="none" className="size-4">
                      <path
                        d="m3.5 8 3 3 6-6"
                        stroke="currentColor"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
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
