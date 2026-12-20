import type { LocaleControls, Translator } from "@voidmix/intl";
import { shared } from "./catalog.ts";
import { isLocale, locales, type Locale } from "./index.ts";

const options = locales.map((value) => ({
  value,
  label: shared[value].languageName,
  lang: value,
}));

type Controls = Pick<LocaleControls<Locale>, "locale" | "setLocale"> & {
  t: Translator<typeof shared.en>;
};

export function preferences({ locale, setLocale, t }: Controls) {
  return {
    language: {
      label: t("language"),
      options,
      value: locale,
      onChange(next: string) {
        if (isLocale(next)) void setLocale(next);
      },
    },
    theme: {
      appearance: t("theme.appearance"),
      light: t("theme.light"),
      system: t("theme.system"),
      dark: t("theme.dark"),
    },
  };
}
