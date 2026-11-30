import { Select as BaseSelect } from "@base-ui/react/select";
import { cn } from "../lib/utils";
import { disabled, field, focus, highlightedItem, sizes, type Size } from "./control-styles";
import { anchoredMotion, overlaySurface } from "./overlay-styles";

export function Select({
  id,
  label,
  items,
  value,
  onValueChange,
  disabled: isDisabled,
  size = "md",
  placeholder,
}: {
  id: string;
  label: string;
  items: readonly { value: string; label: string }[];
  value: string | null;
  onValueChange: (value: string | null) => void;
  disabled?: boolean;
  size?: Size;
  placeholder?: string;
}) {
  return (
    <div className="grid min-w-0 gap-1.5">
      <label htmlFor={id} className="text-xs font-semibold text-muted-foreground">
        {label}
      </label>
      <BaseSelect.Root
        items={items}
        value={value}
        onValueChange={onValueChange}
        disabled={isDisabled}
      >
        <BaseSelect.Trigger
          id={id}
          className={cn(
            "group/select flex w-full min-w-0 items-center justify-between gap-2 text-left text-sm",
            sizes[size],
            field,
            focus,
            disabled,
          )}
        >
          <BaseSelect.Value className="truncate" placeholder={placeholder} />
          <BaseSelect.Icon
            className="text-muted-foreground group-data-popup-open/select:rotate-180 motion-safe:transition-[rotate] motion-safe:duration-150 motion-safe:ease-out"
            aria-hidden="true"
          >
            ⌄
          </BaseSelect.Icon>
        </BaseSelect.Trigger>
        <BaseSelect.Portal>
          <BaseSelect.Positioner sideOffset={5} alignItemWithTrigger={false} className="z-50">
            <BaseSelect.Popup
              className={cn(
                "max-h-(--available-height) max-w-(--available-width) min-w-[min(var(--anchor-width),var(--available-width))] overflow-auto p-1 text-sm",
                overlaySurface,
                anchoredMotion,
              )}
            >
              <BaseSelect.List>
                {items.map((item) => (
                  <BaseSelect.Item
                    key={item.value}
                    value={item.value}
                    className={cn(
                      "grid cursor-default grid-cols-[1rem_1fr] items-center gap-1.5 rounded-control px-2 py-1.5",
                      highlightedItem,
                    )}
                  >
                    <BaseSelect.ItemIndicator aria-hidden="true">✓</BaseSelect.ItemIndicator>
                    <BaseSelect.ItemText className="col-start-2 row-start-1 min-w-0 wrap-anywhere">
                      {item.label}
                    </BaseSelect.ItemText>
                  </BaseSelect.Item>
                ))}
              </BaseSelect.List>
            </BaseSelect.Popup>
          </BaseSelect.Positioner>
        </BaseSelect.Portal>
      </BaseSelect.Root>
    </div>
  );
}
