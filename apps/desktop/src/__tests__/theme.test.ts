import { describe, expect, test } from "vitest";
import {
  applyDocumentTheme,
  readStoredTheme,
  THEME_BOOTSTRAP_SCRIPT,
  THEME_STORAGE_KEY,
  writeStoredTheme,
} from "../theme";

function runBootstrap(storage: { getItem(key: string): string | null }) {
  const dataset: Record<string, string | undefined> = {};
  const fn = new Function("localStorage", "document", THEME_BOOTSTRAP_SCRIPT);
  fn(storage, { documentElement: { dataset } });
  return dataset.theme;
}

describe("desktop theme persistence and first-paint bootstrap", () => {
  test("readStoredTheme accepts light, dark, system and falls back to system on missing, invalid or throwing storage", () => {
    expect(readStoredTheme({ getItem: () => "dark" })).toBe("dark");
    expect(readStoredTheme({ getItem: () => "light" })).toBe("light");
    expect(readStoredTheme({ getItem: () => "system" })).toBe("system");
    expect(readStoredTheme({ getItem: () => null })).toBe("system");
    expect(readStoredTheme({ getItem: () => "sepia" })).toBe("system");
    expect(
      readStoredTheme({
        getItem() {
          throw new Error("storage blocked");
        },
      }),
    ).toBe("system");
  });

  test("writeStoredTheme persists and ignores storage write failures", () => {
    const saved = new Map<string, string>();
    writeStoredTheme("dark", {
      setItem(key, value) {
        saved.set(key, value);
      },
    });
    expect(saved.get(THEME_STORAGE_KEY)).toBe("dark");

    expect(() =>
      writeStoredTheme("light", {
        setItem() {
          throw new Error("quota exceeded");
        },
      }),
    ).not.toThrow();

    const root: { dataset: Record<string, string | undefined> } = { dataset: {} };
    applyDocumentTheme("light", root);
    expect(root.dataset.theme).toBe("light");
  });

  test("THEME_BOOTSTRAP_SCRIPT sets documentElement.dataset.theme before hydration", () => {
    expect(runBootstrap({ getItem: () => "dark" })).toBe("dark");
    expect(runBootstrap({ getItem: () => "light" })).toBe("light");
    expect(runBootstrap({ getItem: () => "system" })).toBe("system");
    expect(runBootstrap({ getItem: () => null })).toBe("system");
    expect(runBootstrap({ getItem: () => "invalid" })).toBe("system");
    expect(
      runBootstrap({
        getItem() {
          throw new Error("storage disabled");
        },
      }),
    ).toBe("system");
  });
});
