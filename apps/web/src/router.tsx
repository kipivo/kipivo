import type { WorkbenchNavigation } from "@kipivo/blocks";
import {
  createRouter,
  Link,
  parseSearchWith,
  stringifySearchWith,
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

function WorkbenchLink({
  href,
  exact,
  ...props
}: React.ComponentProps<WorkbenchNavigation["Link"]>) {
  return <Link {...props} to={href} activeOptions={{ exact }} />;
}

export function useWorkbenchNavigation(): WorkbenchNavigation {
  const navigate = useNavigate();
  return useMemo(
    () => ({
      Link: WorkbenchLink,
      navigate: (href, options) => navigate({ to: href, replace: options?.replace }),
    }),
    [navigate],
  );
}
