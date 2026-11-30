export type Size = "sm" | "md" | "lg";
export const sizes: Record<Size, string> = {
  sm: "h-control-sm px-2.5",
  md: "h-control-md px-3",
  lg: "h-control-lg px-4",
};
export const field = [
  "rounded-control border bg-card text-card-foreground placeholder:text-muted-foreground",
  "border-[color:var(--kip-field-invalid,var(--kip-field-border,var(--input)))]",
  "[--kip-field-shadow:inset_0_1px_2px_color-mix(in_srgb,var(--foreground)_9%,transparent)] shadow-(--kip-field-shadow)",
  "transition-[border-color,box-shadow] duration-140 ease-[ease]",
  "[&:is(:focus-visible,[data-popup-open])]:[--kip-field-border:var(--ring)]",
  "[&:is(:focus-visible,[data-popup-open])]:[--kip-field-shadow:inset_0_0_0_1px_color-mix(in_srgb,var(--ring)_15%,transparent)]",
  "aria-invalid:[--kip-field-invalid:var(--destructive)]",
];

export const highlightedItem = [
  "bg-(color:--kip-item-bg) text-(color:--kip-item-fg)",
  "data-highlighted:[--kip-item-bg:var(--accent)] data-highlighted:[--kip-item-fg:var(--accent-foreground)]",
];
export const focus =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary";
export const disabled = "disabled:cursor-not-allowed disabled:opacity-50 data-disabled:opacity-50";
