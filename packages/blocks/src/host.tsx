import { createContext, useContext, type ReactNode } from "react";

export interface HostCapabilities {
  sidebarTopInset?: number;
  account?: { name?: string; email?: string };
  copyText?: (text: string) => void | Promise<void>;
  openExternal?: (url: string) => void | Promise<void>;
  notify?: (message: string) => void | Promise<void>;
  signIn?: () => void | Promise<void>;
  signOut?: () => void | Promise<void>;
  accountDeleted?: () => void | Promise<void>;
  revealLocalPath?: (path: string) => void | Promise<void>;
  openLocalPath?: (target: { projectId: string; runId: string; branch?: string }) => Promise<void>;
  bindLocalRepository?: (workspaceId: string, title: string) => Promise<string | null>;
}

const HostContext = createContext<HostCapabilities>({});
export function HostProvider({
  capabilities,
  children,
}: {
  capabilities: HostCapabilities;
  children: ReactNode;
}) {
  return <HostContext.Provider value={capabilities}>{children}</HostContext.Provider>;
}
export const useHost = () => useContext(HostContext);
