import type { ReactNode } from "react";
import { Button } from "./button";

export function Notice({
  children,
  retry,
  retryLabel = "Try again",
}: {
  children: ReactNode;
  retry?: () => void;
  retryLabel?: string;
}) {
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-panel border border-border bg-card p-4 text-sm text-muted-foreground shadow-[inset_0_0_0_2px_color-mix(in_srgb,var(--secondary)_70%,transparent)]">
      <p role={retry ? "alert" : "status"}>{children}</p>
      {retry && (
        <Button onClick={retry} size="sm">
          {retryLabel}
        </Button>
      )}
    </div>
  );
}
