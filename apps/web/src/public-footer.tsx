import * as m from "@kipivo/i18n/messages";
import type { Locale } from "@kipivo/i18n/runtime";
import { pathFor } from "./public-seo";

export function PublicFooter({ locale }: { locale: Locale }) {
  return (
    <footer className="flex flex-wrap gap-x-5 gap-y-2 border-t border-line py-6 text-sm text-muted-foreground">
      <span className="me-auto font-semibold text-ink">Kipivo</span>
      <a className="underline underline-offset-4" href={pathFor(locale, "privacy")}>
        {m.publicPrivacyTitle({}, { locale })}
      </a>
      <a className="underline underline-offset-4" href={pathFor(locale, "terms")}>
        {m.publicTermsTitle({}, { locale })}
      </a>
    </footer>
  );
}
