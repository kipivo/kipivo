import { Button as BaseButton } from "@base-ui/react/button";
import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";
import { cn } from "../lib/utils";
import { disabled, focus, sizes } from "./control-styles";

export const buttonVariants = cva(
  [
    "inline-flex shrink-0 items-center justify-center gap-2 rounded-control text-sm font-semibold motion-safe:transition-[background-color,box-shadow,scale] motion-safe:duration-150 motion-safe:active:scale-[.98]",
    focus,
    disabled,
  ],
  {
    variants: {
      size: sizes,
      variant: {
        primary: "bg-primary text-primary-foreground hover:brightness-90",
        secondary: "border border-border bg-card text-foreground hover:bg-muted",
        subtle: "bg-muted text-foreground hover:bg-accent",
        destructive: "bg-destructive/10 text-destructive hover:ring-1 hover:ring-destructive/30",
        pill: "rounded-full bg-primary px-4 text-primary-foreground hover:brightness-90",
        ghost: "text-foreground hover:bg-muted",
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
