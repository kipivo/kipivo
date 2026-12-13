import { createTranslator, type Locale } from "@kipivo/i18n";
import { tokens, type DesignTokens } from "@kipivo/ui/tokens";
import type { MobileDeepLinkRoute } from "./notifications.js";

export type MobileTabId = "inbox" | "review" | "terminal" | "hosts";

export interface MobileTabDescriptor {
  id: MobileTabId;
  label: string;
  badgeCount: number;
}

export interface MobileShellState {
  locale: Locale;
  activeTab: MobileTabId;
  activeWorkspaceId: string | null;
  focusedApprovalId: string | null;
  focusedRunId: string | null;
  connected: boolean;
  theme: DesignTokens;
}

export function createMobileShellState(locale: Locale = "en"): MobileShellState {
  return {
    locale,
    activeTab: "inbox",
    activeWorkspaceId: null,
    focusedApprovalId: null,
    focusedRunId: null,
    connected: false,
    theme: tokens,
  };
}

export function applyMobileDeepLink(
  state: MobileShellState,
  route: MobileDeepLinkRoute,
): MobileShellState {
  state = { ...state, focusedRunId: null, focusedApprovalId: null };
  switch (route.screen) {
    case "approval":
      return {
        ...state,
        activeTab: "inbox",
        activeWorkspaceId: route.workspaceId,
        focusedApprovalId: route.approvalId,
      };
    case "run":
      return {
        ...state,
        activeTab: "review",
        activeWorkspaceId: route.workspaceId,
        focusedRunId: route.runId,
      };
    case "task":
    case "inbox":
      return {
        ...state,
        activeTab: "inbox",
        activeWorkspaceId: route.workspaceId,
      };
  }
}

export function buildMobileTabs(
  state: MobileShellState,
  pendingApprovals: number,
): MobileTabDescriptor[] {
  const t = createTranslator(state.locale);
  return [
    {
      id: "inbox",
      label: t("common.approve"),
      badgeCount: pendingApprovals,
    },
    {
      id: "review",
      label: t("mobile.diff"),
      badgeCount: 0,
    },
    {
      id: "terminal",
      label: t("mobile.terminal"),
      badgeCount: 0,
    },
    {
      id: "hosts",
      label: state.connected ? t("common.connected") : t("common.offline"),
      badgeCount: 0,
    },
  ];
}
