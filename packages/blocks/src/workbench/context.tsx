import type { ClientOptions } from "@kipivo/client";
import { useKipivoClient, type KipivoClient } from "@kipivo/client/react";
import { ToastProvider, TooltipProvider } from "@kipivo/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createContext, useContext, useState, type ComponentType, type ReactNode } from "react";
import { HostProvider, type HostCapabilities } from "../host";
import { useMessages } from "../shared";

export interface WorkbenchHost {
  client: ClientOptions;
  capabilities: HostCapabilities;
  onForeground: (refresh: () => void) => () => void;
}

export interface WorkbenchNavigation {
  Link: ComponentType<{ href: string; exact?: boolean; className?: string; children: ReactNode }>;
  navigate: (href: string, options?: { replace?: boolean }) => Promise<void>;
}

const WorkbenchContext = createContext<{
  client: KipivoClient;
  onForeground: WorkbenchHost["onForeground"];
  navigation: WorkbenchNavigation;
} | null>(null);

export function useWorkbench() {
  const context = useContext(WorkbenchContext);
  if (!context) throw new Error("Missing WorkbenchProvider");
  return context;
}

export function WorkbenchProvider({
  host,
  navigation,
  children,
}: {
  host: WorkbenchHost;
  navigation: WorkbenchNavigation;
  children: ReactNode;
}) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
      }),
  );
  return (
    <QueryClientProvider client={queryClient}>
      <HostProvider capabilities={host.capabilities}>
        <TooltipProvider>
          <WorkbenchClientProvider host={host} navigation={navigation}>
            {children}
          </WorkbenchClientProvider>
        </TooltipProvider>
      </HostProvider>
    </QueryClientProvider>
  );
}

function WorkbenchClientProvider({
  host,
  navigation,
  children,
}: {
  host: WorkbenchHost;
  navigation: WorkbenchNavigation;
  children: ReactNode;
}) {
  const client = useKipivoClient(host.client);
  const { t } = useMessages();
  return (
    <WorkbenchContext.Provider value={{ client, onForeground: host.onForeground, navigation }}>
      <ToastProvider label={t("toast.label")} closeLabel={t("toast.close")}>
        {children}
      </ToastProvider>
    </WorkbenchContext.Provider>
  );
}
