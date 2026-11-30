import type { ConsoleNavigation } from "@kipivo/blocks";
import {
  createRouter,
  Link,
  parseSearchWith,
  stringifySearchWith,
  useHydrated,
  useNavigate,
} from "@tanstack/react-router";
import { useMemo } from "react";
import { routeTree } from "./routeTree.gen";

export function getRouter() {
  return createRouter({
    routeTree,
    defaultPreload: "intent",
    scrollRestoration: true,
    // PKCE values are opaque strings, including values composed entirely of digits.
    parseSearch: parseSearchWith((value) => value),
    stringifySearch: stringifySearchWith(JSON.stringify),
  });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}

function ConsoleLink({ href, exact, ...props }: React.ComponentProps<ConsoleNavigation["Link"]>) {
  const hydrated = useHydrated();
  if (!hydrated) return <a {...props} href={href} />;
  return <Link {...props} to={href} activeOptions={{ exact }} />;
}

export function useConsoleNavigation(): ConsoleNavigation {
  const navigate = useNavigate();
  return useMemo(
    () => ({
      Link: ConsoleLink,
      navigate: (href, options) => {
        const [to, hash] = href.split("#", 2);
        return navigate({ to, hash, replace: options?.replace });
      },
    }),
    [navigate],
  );
}
