import { Button as BaseButton } from "@base-ui/react/button";
import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";
import { cn } from "../lib/utils";
import { disabled, focus, sizes } from "./control-styles";

const buttonVariants = cva(
  [
    "kip-button inline-flex shrink-0 items-center justify-center gap-2 text-sm font-semibold",
    focus,
    disabled,
  ],
  {
    variants: {
      size: sizes,
      variant: {
        primary: "kip-button-primary",
        secondary: "kip-button-secondary",
        ghost: "kip-button-ghost",
      },
    },
    defaultVariants: { size: "md", variant: "secondary" },
  },
);

type Props = Omit<ComponentProps<"button">, "size"> & {
  [Key in keyof VariantProps<typeof buttonVariants>]?: NonNullable<
    VariantProps<typeof buttonVariants>[Key]
  >;
};

export function Button({ className, size, variant, type = "button", ...props }: Props) {
  return (
    <BaseButton
      {...props}
      type={type}
      className={cn(buttonVariants({ size, variant }), className)}
    />
  );
}
