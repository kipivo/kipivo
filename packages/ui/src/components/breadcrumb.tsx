import type { ComponentProps } from "react";
import { cn } from "../lib/utils";

export function Breadcrumb({ children, className, ...props }: ComponentProps<"nav">) {
  return (
    <nav {...props} className={cn("min-w-0 text-sm text-muted-foreground", className)}>
      <ol className="flex min-w-0 flex-wrap items-center gap-2">{children}</ol>
    </nav>
  );
}

export function BreadcrumbItem({ className, ...props }: ComponentProps<"li">) {
  return (
    <li
      {...props}
      className={cn(
        "flex min-w-0 items-center gap-2 last:font-medium last:text-foreground",
        "not-last:after:h-3 not-last:after:rotate-[20deg] not-last:after:border-r not-last:after:border-input",
        className,
      )}
    />
  );
}
