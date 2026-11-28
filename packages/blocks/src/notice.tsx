import { Button } from "@kipivo/ui";
import type { ReactNode } from "react";

export function Notice({ children, retry }: { children: ReactNode; retry?: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-panel border border-line bg-panel p-4 text-sm text-muted-foreground">
      <p role={retry ? "alert" : "status"}>{children}</p>
      {retry && (
        <Button onClick={retry} size="sm">
          Try again
        </Button>
      )}
    </div>
  );
}
