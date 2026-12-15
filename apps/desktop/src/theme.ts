import { resolveTheme, type Theme } from "@kipivo/ui";

export const THEME_SELECTED = "kipivo:theme-selected";

export function selectTheme(value: string) {
  window.dispatchEvent(new CustomEvent(THEME_SELECTED, { detail: resolveTheme(value) }));
}

export const THEME_STORAGE_KEY = "kipivo.theme";

// Runs synchronously in <head> before first paint so saved themes never flash.
export const THEME_BOOTSTRAP_SCRIPT = `(()=>{try{var t=localStorage.getItem("${THEME_STORAGE_KEY}");document.documentElement.dataset.theme=t==="light"||t==="dark"||t==="system"?t:"system"}catch{document.documentElement.dataset.theme="system"}})();`;

export function readStoredTheme(
  storage: Pick<Storage, "getItem"> | null | undefined = typeof localStorage !== "undefined"
    ? localStorage
    : null,
): Theme {
  try {
    return resolveTheme(storage?.getItem(THEME_STORAGE_KEY));
  } catch {
    return "system";
  }
}

export function writeStoredTheme(
  theme: Theme,
  storage: Pick<Storage, "setItem"> | null | undefined = typeof localStorage !== "undefined"
    ? localStorage
    : null,
): void {
  try {
    storage?.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Keep the selection active for the current window even if persistence fails.
  }
}

export function applyDocumentTheme(
  theme: Theme,
  root: { dataset: Record<string, string | undefined> } | null | undefined = typeof document !==
  "undefined"
    ? document.documentElement
    : null,
): void {
  if (root) root.dataset.theme = theme;
}
