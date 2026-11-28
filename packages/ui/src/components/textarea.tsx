import type { ComponentProps } from "react";
import { cn } from "../lib/utils";
import { disabled, field, focus, sizes, type Size } from "./control-styles";

export function Textarea({
  className = "",
  size = "md",
  ...props
}: ComponentProps<"textarea"> & { size?: Size }) {
  return (
    <textarea
      {...props}
      className={cn(
        "block min-h-24 w-full min-w-0 resize-y py-2.5 text-sm",
        field,
        sizes[size],
        focus,
        disabled,
        className,
      )}
    />
  );
}
