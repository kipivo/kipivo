import type { LocaleControls, Translator } from "@voidmix/intl";
import { messages } from "./catalog.js";
import { isLocale, locales, type Locale } from "./index.js";

const options = locales.map((value) => ({
  value,
  label: messages[value].common.languageName,
  lang: value,
}));

type Controls = Pick<LocaleControls<Locale>, "locale" | "setLocale"> & {
  t: Translator<typeof messages.en>;
};

export function preferences({ locale, setLocale, t }: Controls) {
  return {
    language: {
      label: t("common.language"),
      options,
      value: locale,
      onChange(next: string) {
        if (isLocale(next)) void setLocale(next);
      },
    },
    theme: {
      appearance: t("theme.appearance"),
      light: t("common.light"),
      system: t("common.system"),
      dark: t("common.dark"),
    },
  };
}
