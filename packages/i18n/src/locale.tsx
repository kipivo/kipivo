import { createContext, useContext, useState, type ReactNode } from "react";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";
import { baseLocale, type Locale } from "./runtime";

type SetLocale = (locale: Locale) => void;

export interface Translator {
  (fn: (inputs?: Record<string, never>, options?: { locale?: Locale }) => string): string;
  <Inputs extends Record<string, unknown>>(
    fn: (inputs: Inputs, options?: { locale?: Locale }) => string,
    inputs: Inputs,
  ): string;
}

type LocaleState = {
  locale: Locale;
  setLocale: SetLocale;
  t: Translator;
};

function createTranslator(locale: Locale): Translator {
  return ((
    fn: (inputs?: Record<string, unknown>, options?: { locale?: Locale }) => string,
    inputs?: Record<string, unknown>,
  ) => fn(inputs ?? {}, { locale })) as Translator;
}

export function createLocale(runtime: { baseLocale: Locale }) {
  const Context = createContext<StoreApi<LocaleState> | null>(null);
  function LocaleProvider({
    children,
    initialLocale = runtime.baseLocale,
    onLocaleChange,
  }: {
    children: ReactNode;
    initialLocale?: Locale;
    onLocaleChange?: SetLocale;
  }) {
    const [store] = useState(() =>
      createStore<LocaleState>((set, get) => ({
        locale: initialLocale,
        t: createTranslator(initialLocale),
        setLocale(locale) {
          if (locale === get().locale) return;
          set({ locale, t: createTranslator(locale) });
          onLocaleChange?.(locale);
        },
      })),
    );
    return <Context.Provider value={store}>{children}</Context.Provider>;
  }
  function useLocaleStore() {
    const store = useContext(Context);
    if (!store) throw new Error("Missing LocaleProvider");
    return store;
  }
  function useLocale() {
    return useStore(useLocaleStore());
  }
  function useSetLocale() {
    return useStore(useLocaleStore(), (state) => state.setLocale);
  }
  return { LocaleProvider, useLocale, useSetLocale };
}

export const { LocaleProvider, useLocale, useSetLocale } = createLocale({ baseLocale });
