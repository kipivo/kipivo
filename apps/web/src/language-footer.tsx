import { useLocale, useSetLocale } from "@kipivo/i18n";
import { language } from "@kipivo/i18n/messages";
import { isLocale } from "@kipivo/i18n/runtime";
import { LanguageFooter } from "@kipivo/ui";
import { useEffect, useState } from "react";

const options = [
  { value: "en", label: "English", lang: "en" },
  { value: "zh", label: "简体中文", lang: "zh" },
];

export function WebLanguageFooter() {
  const locale = useLocale();
  const setLocale = useSetLocale();
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  return (
    <LanguageFooter
      label={language({}, { locale })}
      value={locale}
      options={options}
      disabled={!ready}
      onChange={(value) => {
        if (isLocale(value)) setLocale(value);
      }}
    />
  );
}
