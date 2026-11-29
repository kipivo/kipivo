import { callbackUrl } from "../pkce";

export function redirectSystemPath({ path }: { path: string }) {
  // WebBrowser handles the callback itself. Keep its query out of the router state.
  return path === callbackUrl || path.startsWith(`${callbackUrl}?`) ? "/sign-in" : path;
}
