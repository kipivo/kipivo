import { expoClient } from "@better-auth/expo/client";
import { createAuthClient } from "better-auth/react";
import { fetch as expoFetch } from "expo/fetch";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";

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
const fallbackUrl = Platform.OS === "android" ? "http://10.0.2.2:3001" : "http://127.0.0.1:3001";

export const authClient = createAuthClient({
  baseURL: apiUrl ?? fallbackUrl,
  fetchOptions: { customFetchImpl: expoFetch },
  plugins: [expoClient({ storage: SecureStore, storagePrefix: "kipivo", disableCache: true })],
});

export async function getSessionBearer() {
  const cookies = await authClient.getCookie();
  for (const entry of cookies.split(";")) {
    const match = /^(?:__Secure-)?better-auth\.session_token=(\S+)$/.exec(entry.trim());
    if (match?.[1]) return match[1];
  }
  return null;
}
