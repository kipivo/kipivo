import { Button as BaseButton } from "@base-ui/react/button";
import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import { Input as BaseInput } from "@base-ui/react/input";
import { ScrollArea as BaseScrollArea } from "@base-ui/react/scroll-area";
import { Select as BaseSelect } from "@base-ui/react/select";
import { Tabs as BaseTabs } from "@base-ui/react/tabs";
import { Tooltip as BaseTooltip } from "@base-ui/react/tooltip";
import type { ComponentProps, ReactNode, RefObject } from "react";

type Size = "sm" | "md" | "lg";
type Tone = "neutral" | "info" | "positive" | "warning" | "danger";
const sizes: Record<Size, string> = {
  sm: "h-control-sm px-2.5",
  md: "h-control-md px-3",
  lg: "h-control-lg px-4",
};
const field = "rounded-control border border-line bg-panel text-ink placeholder:text-muted";
const focus = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";
const disabled = "disabled:cursor-not-allowed disabled:opacity-50 data-disabled:opacity-50";
const tones: Record<Tone, string> = {
  neutral: "bg-raised text-muted",
  info: "bg-accent-soft text-accent",
  positive: "bg-positive-soft text-positive",
  warning: "bg-warning-soft text-warning",
  danger: "bg-danger-soft text-danger",
};
const variants = {
  primary: "bg-accent text-on-accent hover:brightness-90",
  secondary: "border border-line bg-panel text-ink hover:bg-raised",
  ghost: "text-ink hover:bg-raised",
};

export function Button({
  className = "",
  size = "md",
  variant = "secondary",
  type = "button",
  ...props
}: Omit<ComponentProps<"button">, "size"> & { size?: Size; variant?: keyof typeof variants }) {
  return (
    <BaseButton
      {...props}
      type={type}
      className={`inline-flex shrink-0 items-center justify-center gap-2 rounded-control text-sm font-semibold ${sizes[size]} ${variants[variant]} ${focus} ${disabled} ${className}`}
    />
  );
}

export function Input({
  className = "",
  size = "md",
  ...props
}: Omit<ComponentProps<"input">, "size"> & { size?: Size }) {
  return (
    <BaseInput
      {...props}
      className={`w-full min-w-0 text-sm ${field} ${sizes[size]} ${focus} ${disabled} ${className}`}
    />
  );
}

export function Textarea({
  className = "",
  size = "md",
  ...props
}: ComponentProps<"textarea"> & { size?: Size }) {
  return (
    <textarea
      {...props}
      className={`block min-h-24 w-full min-w-0 resize-y py-2.5 text-sm ${field} ${sizes[size]} ${focus} ${disabled} ${className}`}
    />
  );
}

export function Badge({
  children,
  tone = "neutral",
  className = "",
  ...props
}: ComponentProps<"span"> & { tone?: Tone }) {
  return (
    <span
      {...props}
      className={`inline-flex max-w-full items-center gap-1.5 rounded-control px-2 py-1 text-xs leading-none font-semibold ${tones[tone]} ${className}`}
    >
      {children}
    </span>
  );
}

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
      <label htmlFor={id} className="text-xs font-semibold text-muted">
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
          className={`flex w-full min-w-0 items-center justify-between gap-2 text-left text-sm ${sizes[size]} ${field} ${focus} ${disabled}`}
        >
          <BaseSelect.Value className="truncate" placeholder={placeholder} />
          <BaseSelect.Icon className="text-muted" aria-hidden="true">
            ⌄
          </BaseSelect.Icon>
        </BaseSelect.Trigger>
        <BaseSelect.Portal>
          <BaseSelect.Positioner sideOffset={5} alignItemWithTrigger={false} className="z-50">
            <BaseSelect.Popup className="max-h-(--available-height) min-w-(--anchor-width) overflow-auto rounded-control border border-line bg-panel p-1 text-sm text-ink shadow-lg">
              <BaseSelect.List>
                {items.map((item) => (
                  <BaseSelect.Item
                    key={item.value}
                    value={item.value}
                    className="grid cursor-default grid-cols-[1rem_1fr] items-center gap-1.5 rounded-control px-2 py-1.5 data-highlighted:bg-accent-soft data-highlighted:text-accent"
                  >
                    <BaseSelect.ItemIndicator aria-hidden="true">✓</BaseSelect.ItemIndicator>
                    <BaseSelect.ItemText className="col-start-2 row-start-1">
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

export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  returnFocus,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  returnFocus?: RefObject<HTMLElement | null>;
  children: ReactNode;
}) {
  return (
    <BaseDialog.Root open={open} onOpenChange={onOpenChange}>
      <BaseDialog.Portal>
        <BaseDialog.Backdrop className="fixed inset-0 z-50 bg-black/55" />
        <BaseDialog.Popup
          finalFocus={returnFocus}
          className={`fixed top-1/2 left-1/2 z-50 max-h-[85dvh] w-[min(31rem,calc(100%-2rem))] -translate-1/2 overflow-auto rounded-panel border border-line bg-panel p-5 text-ink shadow-xl ${focus}`}
        >
          <BaseDialog.Title className="text-lg font-semibold">{title}</BaseDialog.Title>
          {description && (
            <BaseDialog.Description className="mt-2 text-sm text-muted">
              {description}
            </BaseDialog.Description>
          )}
          <div className="mt-4">{children}</div>
        </BaseDialog.Popup>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  );
}

export function ScrollArea({
  children,
  label,
  className = "",
}: {
  children: ReactNode;
  label: string;
  className?: string;
}) {
  return (
    <BaseScrollArea.Root className="min-w-0">
      <BaseScrollArea.Viewport
        aria-label={label}
        role="region"
        tabIndex={0}
        className={`overscroll-contain ${focus} ${className}`}
      >
        <BaseScrollArea.Content>{children}</BaseScrollArea.Content>
      </BaseScrollArea.Viewport>
      <BaseScrollArea.Scrollbar
        orientation="vertical"
        className="m-1 flex w-1.5 rounded-full bg-line/50"
      >
        <BaseScrollArea.Thumb className="w-full rounded-full bg-muted" />
      </BaseScrollArea.Scrollbar>
      <BaseScrollArea.Scrollbar
        orientation="horizontal"
        className="m-1 flex h-1.5 rounded-full bg-line/50"
      >
        <BaseScrollArea.Thumb className="h-full rounded-full bg-muted" />
      </BaseScrollArea.Scrollbar>
      <BaseScrollArea.Corner />
    </BaseScrollArea.Root>
  );
}

export function Tooltip({
  trigger,
  children,
}: {
  trigger: BaseTooltip.Trigger.Props["render"];
  children: ReactNode;
}) {
  return (
    <BaseTooltip.Root>
      <BaseTooltip.Trigger render={trigger} />
      <BaseTooltip.Portal>
        <BaseTooltip.Positioner sideOffset={5} className="z-50">
          <BaseTooltip.Popup className="rounded-control bg-ink px-2 py-1 text-xs text-panel">
            {children}
          </BaseTooltip.Popup>
        </BaseTooltip.Positioner>
      </BaseTooltip.Portal>
    </BaseTooltip.Root>
  );
}
export const TooltipProvider = BaseTooltip.Provider;

export const Tabs = {
  Root: BaseTabs.Root,
  List: ({ className = "", ...props }: ComponentProps<"div"> & { loopFocus?: boolean }) => (
    <BaseTabs.List
      {...props}
      className={`flex min-w-0 flex-wrap gap-1 border-b border-line ${className}`}
    />
  ),
  Tab: ({ className = "", ...props }: BaseTabs.Tab.Props) => (
    <BaseTabs.Tab
      {...props}
      className={`h-control-md border-b-2 border-transparent px-3 text-sm font-semibold text-muted data-active:border-accent data-active:text-accent ${focus} ${className ?? ""}`}
    />
  ),
  Panel: BaseTabs.Panel,
};
