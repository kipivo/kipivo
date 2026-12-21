import { openUrl } from "@tauri-apps/plugin-opener";
import { createAccount } from "./account/session.ts";
import { credentials } from "./account/storage.ts";
import { isDesktop, isDesktopWeb } from "./runtime.ts";

export type { AccountStatus } from "./account/session.ts";

declare global {
  interface Window {
    readonly __KIPIVO_WEB_ORIGIN__?: string | null;
  }
}

const origin = isDesktop && window.__KIPIVO_WEB_ORIGIN__;
const unavailable = async (): Promise<never> => {
  throw "ACCOUNT_CONFIG";
};

export const desktopAccount = isDesktopWeb
  ? createAccount({
      origin: "http://127.0.0.1:3100",
      store: null,
      async open(url) {
        window.open(url, "_blank", "noopener,noreferrer");
      },
    })
  : origin
    ? createAccount({ origin, store: credentials, open: openUrl })
    : {
        status: unavailable,
        startSignIn: unavailable,
        signOut: unavailable,
        cancelSignIn: () => ({ state: "signedOut" }) as const,
      };
