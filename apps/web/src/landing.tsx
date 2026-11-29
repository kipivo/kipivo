import {
  publicDescription,
  publicDocsTitle,
  publicHeadline,
  publicSignIn,
} from "@kipivo/i18n/messages";
import type { Locale } from "@kipivo/i18n/runtime";
import type { ReactNode } from "react";

export function Landing({ children, locale }: { children: ReactNode; locale: Locale }) {
  return (
    <div className="mx-auto grid min-h-dvh w-full max-w-6xl content-center gap-10 px-6 py-12 md:grid-cols-[1.4fr_1fr] md:items-center md:px-12">
      <section>
        <h1 className="max-w-[14ch] text-[clamp(2.25rem,1.25rem+4vw,4.5rem)] leading-[1.04] font-semibold tracking-tight">
          {publicHeadline({}, { locale })}
        </h1>
        <p className="mt-5 max-w-[44ch] text-base leading-relaxed text-muted-foreground">
          {publicDescription({}, { locale })}
        </p>
        <a
          className="mt-4 inline-block text-sm underline underline-offset-4"
          href={`/${locale}/docs`}
        >
          {publicDocsTitle({}, { locale })}
        </a>
      </section>
      <section
        aria-label={publicSignIn({}, { locale })}
        className="grid gap-4 rounded-panel border border-line bg-panel p-5 sm:p-8"
      >
        {children}
      </section>
    </div>
  );
}
