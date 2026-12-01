export type Size = "sm" | "md" | "lg";
export const sizes: Record<Size, string> = {
  sm: "h-(--spacing-control-sm) px-2.5",
  md: "h-(--spacing-control-md) px-3",
  lg: "h-(--spacing-control-lg) px-4",
};
export const field =
  "rounded-control border border-input bg-card text-card-foreground placeholder:text-muted-foreground motion-safe:transition-colors focus-visible:border-ring aria-invalid:border-destructive";
export const focus =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";
export const disabled = "disabled:cursor-not-allowed disabled:opacity-50 data-disabled:opacity-50";
