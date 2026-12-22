import type { DesktopErrorCode } from "@kipivo/i18n/desktop";

/** Throw a public host code that the desktop translation catalog validates at compile time. */
export function fail(code: DesktopErrorCode): never {
  throw code;
}
