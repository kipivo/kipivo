import { callbackUrl } from "../pkce";

export function redirectSystemPath({ path }: { path: string }) {
  const incoming = URL.parse(path);
  if (incoming?.protocol === "kipivo-mobile:" && incoming.hostname === "expo-sharing")
    return "/dispatch?share=" + Date.now();
  // WebBrowser handles the callback itself. Keep its query out of the router state.
  return path === callbackUrl || path.startsWith(`${callbackUrl}?`) ? "/sign-in" : path;
}
