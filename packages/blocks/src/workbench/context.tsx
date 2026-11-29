import type { ClientOptions } from "@kipivo/client";
import { useKipivoClient, type KipivoClient } from "@kipivo/client/react";
import { createI18n, localeForLanguageTag } from "@kipivo/i18n";
import { ToastProvider, TooltipProvider } from "@kipivo/ui";
import { I18nProvider } from "@lingui/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ComponentType,
  type ReactNode,
} from "react";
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
  const [i18n] = useState(() => createI18n());
  useEffect(() => {
    // Match server rendering on the first paint, then use the host’s language.
    const locale = localeForLanguageTag(navigator.language);
    if (locale !== i18n.locale) i18n.activate(locale);
  }, [i18n]);
  return (
    <QueryClientProvider client={queryClient}>
      <I18nProvider i18n={i18n}>
        <HostProvider capabilities={host.capabilities}>
          <TooltipProvider>
            <WorkbenchClientProvider host={host} navigation={navigation}>
              {children}
            </WorkbenchClientProvider>
          </TooltipProvider>
        </HostProvider>
      </I18nProvider>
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
