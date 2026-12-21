import { isTauri } from "@tauri-apps/api/core";

declare const __KIPIVO_DESKTOP_WEB__: boolean;

export const isDesktop = isTauri();
export const isDesktopWeb =
  typeof __KIPIVO_DESKTOP_WEB__ !== "undefined" &&
  __KIPIVO_DESKTOP_WEB__ &&
  !isDesktop &&
  window.location.origin === "http://127.0.0.1:1420";
