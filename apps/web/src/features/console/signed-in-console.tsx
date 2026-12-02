import { MotionRoot } from "@kipivo/ui/motion";
import { ConsoleLayout, ConsoleProvider, type ConsoleHost } from "@kipivo/blocks";
import { consolePaths } from "@kipivo/blocks/console-paths";
import { getRouteApi, Outlet, useLocation, useParams, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { authRequest, useBrowserAccount } from "../auth/auth";
import { useConsoleNavigation } from "../../router";

const consoleRoute = getRouteApi("/(console)/console");

export default function SignedInConsole() {
  const { origin } = useRouter();
  const [host] = useState(() => createBrowserHost(origin));
  const navigation = useConsoleNavigation();
  const account = useBrowserAccount();
  const workspaceId = useParams({ strict: false, select: (params) => params.workspaceId });
  const botWorkbench = useLocation({
    select: ({ pathname }) => !!workspaceId && consolePaths.isBots(workspaceId, pathname),
  });
  const initialWorkspaces = consoleRoute.useLoaderData()?.workspaces;
  return (
    <MotionRoot>
      <ConsoleProvider host={host} navigation={navigation} account={account}>
        <ConsoleLayout
          workspaceId={workspaceId}
          initialWorkspaces={initialWorkspaces}
          botWorkbench={botWorkbench}
        >
          <Outlet />
        </ConsoleLayout>
      </ConsoleProvider>
    </MotionRoot>
  );
}

// Browser capabilities are invoked after hydration. The host can also render on the server.
function createBrowserHost(baseUrl: string): ConsoleHost {
  return {
    client: {
      baseUrl,
      fetch: (input, init) => window.fetch(input, init),
      auth: { kind: "cookie" },
    },
    capabilities: {
      diagnosticVersion: () => import.meta.env.VITE_KIPIVO_VERSION ?? "0.0.0",
      webAuth: authRequest,
      promptLinkBase: () => baseUrl + "/dispatch",
      shortPromptLinkBase: () => baseUrl,
      copyText: (text) => navigator.clipboard.writeText(text),
      signOut: async () => {
        await authRequest("sign-out", {});
        window.location.replace("/");
      },
      accountDeleted: async () => {
        await authRequest("sign-out", {}).catch(() => undefined);
        window.location.replace("/sign-in");
      },
    },
    onForeground(refresh) {
      const onChange = () => {
        if (document.visibilityState === "visible") refresh();
      };
      document.addEventListener("visibilitychange", onChange);
      return () => document.removeEventListener("visibilitychange", onChange);
    },
  };
}
