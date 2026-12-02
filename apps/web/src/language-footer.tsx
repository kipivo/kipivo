import { useLocale, useSetLocale } from "@kipivo/i18n";
import { language } from "@kipivo/i18n/messages";
import { isLocale } from "@kipivo/i18n/runtime";
import { LanguageFooter } from "@kipivo/ui";
import { useSyncExternalStore } from "react";

const options = [
  { value: "en", label: "English", lang: "en" },
  { value: "zh", label: "简体中文", lang: "zh" },
];
const subscribe = () => () => {};
const clientReady = () => true;
const serverReady = () => false;

export function WebLanguageFooter() {
  const locale = useLocale();
  const setLocale = useSetLocale();
  const ready = useSyncExternalStore(subscribe, clientReady, serverReady);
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
