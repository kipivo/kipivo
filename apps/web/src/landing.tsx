import { Button } from "@kipivo/ui";
import type { ReactNode } from "react";

export function Landing({ children }: { children: ReactNode }) {
  return (
    <main className="mx-auto grid min-h-dvh w-full max-w-6xl content-center gap-10 px-6 py-12 md:grid-cols-[1.4fr_1fr] md:items-center md:px-12">
      <section>
        <p className="mb-5 font-mono text-sm font-semibold text-accent">Kipivo</p>
        <h1 className="max-w-[14ch] text-[clamp(2.25rem,1.25rem+4vw,4.5rem)] leading-[1.04] font-semibold tracking-tight">
          From task to reviewed change.
        </h1>
        <p className="mt-5 max-w-[44ch] text-base leading-relaxed text-muted">
          Dispatch tasks to your own runners, follow their progress, and review the diff before
          merging.
        </p>
      </section>
      <section
        aria-label="Sign in to Kipivo"
        className="grid gap-4 rounded-panel border border-line bg-panel p-5 sm:p-8"
      >
        {children}
      </section>
    </main>
  );
}

export function Notice({ children, retry }: { children: ReactNode; retry?: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-panel border border-line bg-panel p-4 text-sm text-muted">
      <p role={retry ? "alert" : "status"}>{children}</p>
      {retry && (
        <Button onClick={retry} size="sm">
          Try again
        </Button>
      )}
    </div>
  );
}
