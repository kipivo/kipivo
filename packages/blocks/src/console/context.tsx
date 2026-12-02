import { useLocale } from "@kipivo/i18n";
import * as m from "@kipivo/i18n/messages";
import { DiagnosticsController } from "./diagnostics";
import type { ClientOptions } from "@kipivo/client";
import { useKipivoClient, type KipivoClient } from "@kipivo/client/react";
import { ToastProvider, TooltipProvider } from "@kipivo/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createContext,
  useContext,
  useState,
  type ComponentType,
  type MouseEventHandler,
  type ReactNode,
} from "react";
import { HostProvider, type HostCapabilities } from "../host";

export interface ConsoleHost {
  client: ClientOptions;
  capabilities: HostCapabilities;
  onForeground: (refresh: () => void) => () => void;
}

export interface ConsoleNavigation {
  Link: ComponentType<{
    href: string;
    exact?: boolean;
    className?: string;
    children: ReactNode;
    onClick?: MouseEventHandler<HTMLAnchorElement>;
    title?: string;
    "aria-label"?: string;
    "aria-description"?: string;
  }>;
  navigate: (href: string, options?: { replace?: boolean }) => Promise<void>;
}

const ConsoleContext = createContext<{
  client: KipivoClient;
  onForeground: ConsoleHost["onForeground"];
  navigation: ConsoleNavigation;
} | null>(null);

export function useConsole() {
  const context = useContext(ConsoleContext);
  if (!context) throw new Error("Missing ConsoleProvider");
  return context;
}

export function ConsoleProvider({
  host,
  navigation,
  account,
  children,
}: {
  host: ConsoleHost;
  navigation: ConsoleNavigation;
  account?: HostCapabilities["account"];
  children: ReactNode;
}) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            retry: false,
            refetchOnWindowFocus: false,
            staleTime: 30_000,
          },
        },
      }),
  );
  return (
    <QueryClientProvider client={queryClient}>
      <HostProvider capabilities={account ? { ...host.capabilities, account } : host.capabilities}>
        <TooltipProvider>
          <ConsoleClientProvider host={host} navigation={navigation}>
            {children}
          </ConsoleClientProvider>
        </TooltipProvider>
      </HostProvider>
    </QueryClientProvider>
  );
}

function ConsoleClientProvider({
  host,
  navigation,
  children,
}: {
  host: ConsoleHost;
  navigation: ConsoleNavigation;
  children: ReactNode;
}) {
  const client = useKipivoClient(host.client);
  const { t } = useLocale();
  return (
    <ConsoleContext.Provider value={{ client, onForeground: host.onForeground, navigation }}>
      <ToastProvider label={t(m.toastLabel)} closeLabel={t(m.toastClose)}>
        <DiagnosticsController client={client} />
        {children}
      </ToastProvider>
    </ConsoleContext.Provider>
  );
}
