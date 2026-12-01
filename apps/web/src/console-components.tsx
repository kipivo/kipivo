import { lazy, type ComponentType } from "react";

function preloadForSsr<Props extends object>(
  load: () => Promise<{ default: ComponentType<Props> }>,
) {
  let serverComponent: ComponentType<Props> | undefined;
  const Lazy = lazy(load);
  return {
    async preload() {
      serverComponent ??= (await load()).default;
    },
    Component(props: Props) {
      // SSR preloads the view before streaming. The browser retains React.lazy's hydration behavior.
      const View = (import.meta.env.SSR && serverComponent) || Lazy;
      return <View {...props} />;
    },
  };
}

export const { Component: SignedInConsole, preload: preloadConsole } = preloadForSsr(
  () => import("./signed-in-console"),
);
export const { Component: ConsoleHubLayout, preload: preloadConsoleHubLayout } = preloadForSsr(
  async () => ({
    default: (await import("@kipivo/blocks")).ConsoleHubLayout,
  }),
);
export const { Component: WorkspaceIndex, preload: preloadWorkspaceIndex } = preloadForSsr(
  async () => ({
    default: (await import("@kipivo/blocks")).WorkspaceIndex,
  }),
);
