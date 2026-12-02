import {
  CryptoDigestAlgorithm,
  CryptoEncoding,
  digestStringAsync,
  getRandomBytesAsync,
} from "expo-crypto";
import { getNetworkStateAsync } from "expo-network";
import { endRunActivity } from "./run-activity/activity";
import { clearOfflineData } from "./offline-files";
import { fetch as expoFetch } from "expo/fetch";
import * as SecureStore from "expo-secure-store";
import * as WebBrowser from "expo-web-browser";
import { z } from "zod";
import { callbackUrl, encodeBase64Url, readCallback } from "./pkce";

function apiOrigin(value: string | undefined) {
  try {
    const url = new URL(value ?? "");
    if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) return;
    if (url.protocol === "https:" || (__DEV__ && url.protocol === "http:")) return url.origin;
  } catch {
    return;
  }
}

export const apiUrl = apiOrigin(process.env.EXPO_PUBLIC_API_URL);
const tokenKey =
  apiUrl &&
  `kipivo.session.${apiUrl.replace(/[^A-Za-z0-9.-]/g, (char) => `_${char.charCodeAt(0)}_`)}`;
const accountKey = tokenKey && tokenKey + ".offline-account";
const exchangeResult = z.object({
  session_token: z.string().min(1),
  token_type: z.literal("Bearer"),
});
const sessionResult = z
  .object({
    user: z.object({
      id: z.string().min(1),
      name: z.string().optional(),
      email: z.string().optional(),
    }),
  })
  .nullable();
export type MobileAccount = NonNullable<z.infer<typeof sessionResult>>["user"];

export function getSessionBearer() {
  return tokenKey ? SecureStore.getItemAsync(tokenKey) : Promise.resolve(null);
}

function authFetch(path: string, init: RequestInit) {
  if (!apiUrl) throw new Error("Control plane is not configured");
  return expoFetch(`${apiUrl}${path}`, { ...init, credentials: "omit", redirect: "error" });
}

export async function signInWithBrowser() {
  if (!apiUrl || !tokenKey) throw new Error("Control plane is not configured");
  const verifier = encodeBase64Url(await getRandomBytesAsync(32));
  const state = encodeBase64Url(await getRandomBytesAsync(32));
  const digest = await digestStringAsync(CryptoDigestAlgorithm.SHA256, verifier, {
    encoding: CryptoEncoding.BASE64,
  });
  const code_challenge = digest.replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
  const search = new URLSearchParams({ code_challenge, state });
  const result = await WebBrowser.openAuthSessionAsync(
    `${apiUrl}/mobile-sign-in?${search}`,
    callbackUrl,
  );
  if (result.type !== "success") return false;
  const code = readCallback(result.url, state);
  if (!code) throw new Error("Invalid sign-in callback");
  const response = await authFetch("/api/mobile/exchange", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code, code_verifier: verifier }),
  });
  if (!response.ok) throw new Error("Sign-in exchange failed");
  const { session_token } = exchangeResult.parse(await response.json());
  if (accountKey) await SecureStore.deleteItemAsync(accountKey);
  clearOfflineData();
  await SecureStore.setItemAsync(tokenKey, session_token);
  return true;
}

export async function getMobileSession() {
  const token = await getSessionBearer();
  if (!token || !tokenKey) {
    await endRunActivity().catch(() => {});
    return null;
  }
  const network = await getNetworkStateAsync();
  if (accountKey && (network.isConnected === false || network.isInternetReachable === false)) {
    const account = await SecureStore.getItemAsync(accountKey);
    return account ? sessionResult.parse(JSON.parse(account)) : null;
  }
  const response = await authFetch("/api/auth/get-session", {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!response.ok && response.status !== 401 && response.status !== 403)
    throw new Error("Session check failed");
  const session = response.ok ? sessionResult.parse(await response.json()) : null;
  if (!session) await clearLocalSession();
  else if (accountKey) await SecureStore.setItemAsync(accountKey, JSON.stringify(session));
  return session;
}

export async function clearLocalSession() {
  const cleanup = endRunActivity().catch(() => {});
  if (tokenKey) await SecureStore.deleteItemAsync(tokenKey);
  if (accountKey) await SecureStore.deleteItemAsync(accountKey);
  clearOfflineData();
  await cleanup;
}

// Clear the device credential even if revocation was unable to reach the control plane.
export async function signOutSession() {
  let revoked = false;
  try {
    const token = await getSessionBearer();
    revoked =
      !token ||
      (
        await authFetch("/api/auth/sign-out", {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        })
      ).ok;
  } catch {
    // The caller reports incomplete remote cleanup after signing out locally.
  } finally {
    await clearLocalSession();
  }
  return revoked;
}
