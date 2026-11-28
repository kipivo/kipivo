import { Button as BaseButton } from "@base-ui/react/button";
import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";
import { cn } from "../lib/utils";
import { disabled, focus, sizes } from "./control-styles";

const buttonVariants = cva(
  [
    "inline-flex shrink-0 items-center justify-center gap-2 rounded-control text-sm font-semibold",
    focus,
    disabled,
  ],
  {
    variants: {
      size: sizes,
      variant: {
        primary: "bg-primary text-on-accent hover:brightness-90",
        secondary: "border border-line bg-panel text-ink hover:bg-raised",
        ghost: "text-ink hover:bg-raised",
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
