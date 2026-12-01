import { publicDocsTitle, publicSignIn } from "@kipivo/i18n/messages";
import type { Locale } from "@kipivo/i18n/runtime";
import type { ReactNode } from "react";

export function Landing({ children, locale }: { children: ReactNode; locale: Locale }) {
  return (
    <div className="mx-auto grid min-h-[75dvh] w-full max-w-lg content-center gap-5 px-4 py-10 sm:px-6">
      <header className="flex flex-wrap items-center justify-between gap-3 px-1">
        <a href="/" className="text-lg font-bold tracking-tight">
          Kipivo
        </a>
        <a
          href={`/${locale}/docs`}
          className="text-sm text-muted-foreground underline-offset-4 hover:underline"
        >
          {publicDocsTitle({}, { locale })}
        </a>
      </header>
      <section
        aria-label={publicSignIn({}, { locale })}
        className="grid min-w-0 gap-4 rounded-panel border border-line bg-panel p-5 shadow-card sm:p-8"
      >
        {children}
      </section>
    </div>
  );
}
