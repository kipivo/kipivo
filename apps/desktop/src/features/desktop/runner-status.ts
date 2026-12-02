import type { Locale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";

export function runnerStatusLabel(status: string, locale: Locale): string {
  switch (status) {
    case "checking":
      return m.desktopRunnerChecking({}, { locale });
    case "reused":
      return m.desktopRunnerReused({}, { locale });
    case "started":
      return m.desktopRunnerStarted({}, { locale });
    default:
      return status;
  }
}
