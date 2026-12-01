import * as m from "@kipivo/i18n/messages";
import type { Locale } from "@kipivo/i18n/runtime";
import { pathFor } from "./public-seo";

export function PublicFooter({ locale }: { locale: Locale }) {
  return (
    <footer className="flex flex-wrap items-center justify-between gap-x-6 gap-y-4 border-t border-border py-7 text-sm sm:py-9">
      <a
        href={pathFor(locale)}
        className="inline-flex items-center gap-2 font-semibold text-foreground"
      >
        <img src="/favicon.svg" alt="" className="size-6" />
        Kipivo
      </a>
      <nav aria-label={m.publicNav({}, { locale })} className="flex flex-wrap gap-x-5 gap-y-2">
        <a
          className="text-muted-foreground underline-offset-4 hover:underline"
          href={pathFor(locale, "privacy")}
        >
          {m.publicPrivacyTitle({}, { locale })}
        </a>
        <a
          className="text-muted-foreground underline-offset-4 hover:underline"
          href={pathFor(locale, "terms")}
        >
          {m.publicTermsTitle({}, { locale })}
        </a>
      </nav>
    </footer>
  );
}
