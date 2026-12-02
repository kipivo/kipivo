import { useLocale } from "@kipivo/i18n";
import { publicSkip } from "@kipivo/i18n/messages";
import { isLocale } from "@kipivo/i18n/runtime";
import { SkipLink } from "@kipivo/ui";
import { useSystemTheme } from "@kipivo/ui/hooks/document-theme";
import { HeadContent, Scripts, useMatches } from "@tanstack/react-router";
import type { ReactNode } from "react";

export function WebDocument({ children }: { children: ReactNode }) {
  useSystemTheme();
  const { locale: preference } = useLocale();
  const publicLanguage = useMatches({
    select: (matches) => {
      if (matches.some((match) => match._notFound)) return undefined;
      const params = matches.at(-1)?.params;
      return params && "lang" in params && isLocale(params.lang) ? params.lang : undefined;
    },
  });
  const locale = publicLanguage ?? preference;
  return (
    <html lang={locale}>
      <head>
        <HeadContent />
      </head>
      <body>
        <SkipLink href="#main" label={publicSkip({}, { locale })} />
        {children}
        <Scripts />
      </body>
    </html>
  );
}
