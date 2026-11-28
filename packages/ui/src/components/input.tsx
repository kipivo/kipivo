import { Input as BaseInput } from "@base-ui/react/input";
import type { ComponentProps } from "react";
import { cn } from "../lib/utils";
import { disabled, field, focus, sizes, type Size } from "./control-styles";

export function Input({
  className = "",
  size = "md",
  ...props
}: Omit<ComponentProps<"input">, "size"> & { size?: Size }) {
  return (
    <BaseInput
      {...props}
      className={cn("w-full min-w-0 text-sm", field, sizes[size], focus, disabled, className)}
    />
  );
}
