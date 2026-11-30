import { Button as BaseButton } from "@base-ui/react/button";
import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";
import { cn } from "../lib/utils";
import { disabled, focus, sizes } from "./control-styles";

// Keep the background utility overridable while hover changes its value.
const hoverSecondary =
  "hover:not-disabled:not-data-disabled:[--kip-button-hover-bg:var(--secondary)]";

const buttonVariants = cva(
  [
    "inline-flex shrink-0 items-center justify-center gap-2 rounded-control text-sm font-semibold",
    "scale-[var(--kip-button-scale,none)]",
    "transition-[background-color,box-shadow,scale] duration-120 ease-[ease]",
    "motion-safe:active:not-disabled:not-data-disabled:[--kip-button-scale:0.97]",
    focus,
    disabled,
  ],
  {
    variants: {
      size: sizes,
      variant: {
        primary: [
          "bg-[color:var(--kip-button-hover-bg,var(--primary))] text-primary-foreground",
          "bg-[image:linear-gradient(light-dark(rgb(255_255_255/14%),rgb(255_255_255/22%)),transparent_60%,light-dark(rgb(0_0_0/12%),rgb(0_0_0/7%)))]",
          "shadow-[inset_0_1px_rgb(255_255_255/30%),inset_0_0_0_1px_rgb(0_0_0/12%),0_1px_2px_rgb(0_0_0/18%)]",
          "hover:not-disabled:not-data-disabled:[--kip-button-hover-bg:color-mix(in_srgb,var(--primary)_90%,var(--foreground))]",
        ],
        secondary: [
          "border border-border bg-[color:var(--kip-button-hover-bg,var(--card))] text-foreground",
          "shadow-[inset_0_1px_rgb(255_255_255/10%),0_1px_2px_rgb(0_0_0/7%)]",
          hoverSecondary,
        ],
        ghost: [
          "bg-[color:var(--kip-button-hover-bg,transparent)] text-foreground",
          hoverSecondary,
        ],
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
