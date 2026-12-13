import { allowedEndpoint, allowLocal } from "../lib/auth-endpoint";
import { sessionValid } from "@kipivo/client";
import { createTauriBridgeFetch, KipivoClient, type TauriBridgeInvoke } from "@kipivo/client";
import { invoke } from "@tauri-apps/api/core";
import { type DesktopAuthAccount } from "../features/onboarding/onboarding-gate";
export const AUTH_STORAGE_KEY = "kipivo.desktop.auth.v2";
export const ONBOARDING_STORAGE_KEY = "kipivo.desktop.onboarded.v1";

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function readStoredAccount(): (DesktopAuthAccount & { nativeToken?: boolean }) | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(AUTH_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as DesktopAuthAccount & { nativeToken?: boolean };
    if (!parsed?.user?.id || !parsed.expiresAt) return null;
    if (!sessionValid(parsed.expiresAt) || !allowedEndpoint(parsed.apiBaseUrl, allowLocal)) {
      window.localStorage.removeItem(AUTH_STORAGE_KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function readOnboardingDone(userId: string): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(`${ONBOARDING_STORAGE_KEY}:${userId}`) === "true";
  } catch {
    return false;
  }
}

export function desktopClient(userId?: string) {
  const bridgeInvoke: TauriBridgeInvoke = (command, args) => invoke(command, { ...args, userId });
  const fetchImpl = isTauriRuntime() ? createTauriBridgeFetch(bridgeInvoke) : globalThis.fetch;
  return new KipivoClient({
    fetchImpl: (input, init) => {
      if (!userId || readStoredAccount()?.user.id !== userId)
        throw new Error("Sign in to access this workspace");
      return fetchImpl(input, init);
    },
    clientKind: "local",
    clientName: "kipivo-desktop",
    clientVersion: "0.0.1-canary.0",
    deviceId: "host-local-desktop",
  });
}
