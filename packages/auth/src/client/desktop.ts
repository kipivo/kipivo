import { createAuthClient } from "better-auth/client";
import { deviceAuthorizationClient } from "better-auth/client/plugins";

// Keep this entry free of the browser singleton. Bundled WebViews have a non-HTTP origin.
export function createDesktopAuthClient(baseURL: string, customFetchImpl?: typeof fetch) {
  return createAuthClient({
    baseURL,
    disableDefaultFetchPlugins: true,
    plugins: [deviceAuthorizationClient()],
    fetchOptions: {
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      referrerPolicy: "no-referrer",
      // An empty or malformed response must never look like a revoked (JSON null) session.
      jsonParser: JSON.parse,
      onResponse({ response }) {
        if (
          response.ok &&
          (response.status !== 200 ||
            !/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type") ?? ""))
        ) {
          throw new Error("Invalid auth response");
        }
      },
      customFetchImpl: customFetchImpl ?? fetch,
    },
  });
}
