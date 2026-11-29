import { createContext, useContext, useState, type ReactNode } from "react";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";
import { baseLocale, type Locale } from "./runtime";

type SetLocale = (locale: Locale) => void;
type LocaleState = { locale: Locale; setLocale: SetLocale };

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
        setLocale(locale) {
          if (locale === get().locale) return;
          set({ locale });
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
    return useStore(useLocaleStore(), (state) => state.locale);
  }
  function useSetLocale() {
    return useStore(useLocaleStore(), (state) => state.setLocale);
  }
  return { LocaleProvider, useLocale, useSetLocale };
}

export const { LocaleProvider, useLocale, useSetLocale } = createLocale({ baseLocale });
