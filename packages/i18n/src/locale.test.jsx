import { expect, test } from "bun:test";
import { act } from "react";
import { create } from "react-test-renderer";
import { createLocale } from "./locale";

const { LocaleProvider, useLocale, useSetLocale } = createLocale({ baseLocale: "en" });

test("locale updates only the owning tree and not setter-only subscribers", async () => {
  const changes = [];
  let setterRenders = 0;
  let setFirst;
  function Setter() {
    setFirst = useSetLocale();
    setterRenders++;
    return null;
  }
  function Reader() {
    return <span>{useLocale()}</span>;
  }
  let tree;
  const read = () => tree.root.findAllByType("span").map((node) => node.children.join(""));
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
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
    await act(() => setFirst("zh"));
    expect(read()).toEqual(["zh", "en"]);
    expect(changes).toEqual(["zh"]);
    expect(setterRenders).toBe(1);
    await act(() => setFirst("zh"));
    expect(changes).toEqual(["zh"]);
  } finally {
    await act(() => tree?.unmount());
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  }
});
