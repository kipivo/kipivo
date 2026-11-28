import { HostProvider } from "@kipivo/blocks";
import { createI18n, translate, type Locale } from "@kipivo/i18n";
import { Button, TooltipProvider } from "@kipivo/ui";
import { I18nProvider } from "@lingui/react";
import { useEffect, useState, type ReactNode } from "react";
import "../src/lab.css";

export const Provider = ({ children }: { children: ReactNode }) => {
  const [i18n] = useState(() => createI18n());
  const [locale, setLocale] = useState<Locale>("en");
  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);
  function changeLocale(next: Locale) {
    i18n.activate(next);
    setLocale(next);
  }
  return (
    <I18nProvider i18n={i18n}>
      <HostProvider capabilities={{ copyText: (text) => navigator.clipboard.writeText(text) }}>
        <TooltipProvider>
          <div
            lang={locale}
            className="min-h-full rounded-panel border border-line bg-canvas p-3 font-sans text-ink sm:p-6"
          >
            <header className="mx-auto mb-5 flex max-w-7xl flex-wrap items-center justify-between gap-3 border-b border-line pb-4">
              <p className="text-lg font-semibold tracking-tight">
                Kipivo{" "}
                <span className="ml-1 text-sm font-normal text-muted-foreground">/ Ladle</span>
              </p>
              <div
                role="group"
                aria-label={translate(i18n, "lab.language")}
                className="flex items-center gap-1"
              >
                <Button
                  size="sm"
                  variant={locale === "en" ? "primary" : "ghost"}
                  aria-pressed={locale === "en"}
                  onClick={() => changeLocale("en")}
                >
                  English
                </Button>
                <Button
                  size="sm"
                  variant={locale === "zh" ? "primary" : "ghost"}
                  aria-pressed={locale === "zh"}
                  onClick={() => changeLocale("zh")}
                >
                  中文
                </Button>
              </div>
            </header>
            <div className="mx-auto max-w-7xl">{children}</div>
          </div>
        </TooltipProvider>
      </HostProvider>
    </I18nProvider>
  );
};
