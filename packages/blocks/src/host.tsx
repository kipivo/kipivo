import { RenderHostProvider } from "@kipivo/diff/render-host";
import { createContext, useContext, type ReactNode } from "react";

export type LocalRepositoryCandidate = { id: string; label: string; ready: boolean };

export interface HostCapabilities {
  nativeDiagnostics?: (enabled: boolean) => Promise<{ line: number; column: number } | null>;
  diagnosticVersion?: () => string | Promise<string>;
  sidebarTopInset?: number;
  account?: { name?: string; email?: string };
  promptLinkBase?: () => string;
  shortPromptLinkBase?: () => string;
  readDispatchClipboard?: () => Promise<string>;
  captureDispatchScreenshot?: () => Promise<File | null>;
  copyText?: (text: string) => void | Promise<void>;
  openExternal?: (url: string) => void | Promise<void>;
  notify?: (message: string) => void | Promise<void>;
  signIn?: () => void | Promise<void>;
  webAuth?: (path: string, body?: object, headers?: Record<string, string>) => Promise<unknown>;
  openBrowserSecurity?: (workspaceId: string) => Promise<void>;
  signOut?: () => void | Promise<void>;
  accountDeleted?: () => void | Promise<void>;
  revealLocalPath?: (path: string) => void | Promise<void>;
  focusTerminal?: (approvalId: string) => Promise<void>;
  terminalApprovalNotification?: (notice: {
    approvalId: string;
    title: string;
    body: string;
    approveLabel?: string;
  }) => Promise<"open" | "approve" | undefined>;
  openLocalPath?: (target: { projectId: string; runId: string; branch?: string }) => Promise<void>;
  scanLocalRepositories?: (
    workspaceId: string,
    title: string,
  ) => Promise<LocalRepositoryCandidate[] | null>;
  bindScannedRepositories?: (
    workspaceId: string,
    ids: string[],
  ) => Promise<{ id: string; projectId: string | null }[]>;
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
  return (
    <HostContext.Provider value={capabilities}>
      <RenderHostProvider copyText={capabilities.copyText}>{children}</RenderHostProvider>
    </HostContext.Provider>
  );
}
export const useHost = () => useContext(HostContext);
