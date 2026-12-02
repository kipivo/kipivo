import { expect, test } from "bun:test";
import { act } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import * as m from "../generated/messages.js";
import { createLocale } from "./locale";
import type { Locale } from "./runtime";

const { LocaleProvider, useLocale, useSetLocale } = createLocale({ baseLocale: "en" });

test("locale updates only the owning tree and not setter-only subscribers", async () => {
  const changes: Locale[] = [];
  let setterRenders = 0;
  let setFirst: ((locale: Locale) => void) | undefined;
  function Setter() {
    setFirst = useSetLocale();
    setterRenders++;
    return null;
  }
  function Reader() {
    const { locale } = useLocale();
    return <span>{locale}</span>;
  }
  let tree: ReactTestRenderer | undefined;
  const read = () => tree!.root.findAllByType("span").map((node) => node.children.join(""));
  const actEnv = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  actEnv.IS_REACT_ACT_ENVIRONMENT = true;
  try {
    await act(() => {
      tree = create(
        <>
          <LocaleProvider onLocaleChange={(locale) => changes.push(locale)}>
            <Setter />
            <Reader />
          </LocaleProvider>
          <LocaleProvider>
            <Reader />
          </LocaleProvider>
        </>,
      );
    });
    expect(read()).toEqual(["en", "en"]);
    expect(changes).toEqual([]);
    await act(() => setFirst!("zh"));
    expect(read()).toEqual(["zh", "en"]);
    expect(changes).toEqual(["zh"]);
    expect(setterRenders).toBe(1);
    await act(() => setFirst!("zh"));
    expect(changes).toEqual(["zh"]);
  } finally {
    await act(() => tree?.unmount());
    delete actEnv.IS_REACT_ACT_ENVIRONMENT;
  }
});

test("useLocale().t binds the active locale for static and parameterized Paraglide messages", async () => {
  let setLocale: ((locale: Locale) => void) | undefined;
  function View() {
    const { t, setLocale: set } = useLocale();
    setLocale = set;
    return (
      <>
        <span>{t(m.botSend)}</span>
        <span>{t(m.botMessageTo, { name: "Kipivo" })}</span>
      </>
    );
  }
  let tree: ReactTestRenderer | undefined;
  const read = () => tree!.root.findAllByType("span").map((node) => node.children.join(""));
  const actEnv = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  actEnv.IS_REACT_ACT_ENVIRONMENT = true;
  try {
    await act(() => {
      tree = create(
        <LocaleProvider>
          <View />
        </LocaleProvider>,
      );
    });
    expect(read()).toEqual(["Send", "Message Kipivo"]);
    await act(() => setLocale!("zh"));
    expect(read()).toEqual(["发送", "给 Kipivo 发消息"]);
  } finally {
    await act(() => tree?.unmount());
    delete actEnv.IS_REACT_ACT_ENVIRONMENT;
  }
});
