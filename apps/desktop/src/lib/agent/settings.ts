import type { Locale } from "@kipivo/i18n";
import { commands } from "../webview.bindings.gen.js";

declare global {
  interface Window {
    readonly __KIPIVO_SETTINGS__?: string;
  }
}

export function settingsChannel() {
  return window.__KIPIVO_SETTINGS__;
}

export function openSettings(locale: Locale, channel: string) {
  return commands.openSettings(locale, channel);
}

export function controlSettings(locale?: Locale) {
  return commands.controlSettings(locale ? { type: "title", locale } : { type: "close" });
}
