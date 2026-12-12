import type { ParsedDiffFile } from "@kipivo/features/diff";
import type { Approval } from "@kipivo/protocol/domain";
import { createTranslator, type Locale } from "@kipivo/ui/i18n";
import { tokens, type DesignTokens } from "@kipivo/ui/tokens";
import type { PairedHostProfile } from "./pairing.js";
import type { MobilePtyViewState } from "./pty.js";

export interface InboxScreenViewModel {
  title: string;
  approveLabel: string;
  denyLabel: string;
  pendingCount: number;
  items: Array<{
    id: string;
    actionKind: string;
    summary: string;
    digestPreview: string;
    expiresAt: string;
  }>;
  theme: DesignTokens;
}

export interface ReviewScreenViewModel {
  runId: string;
  totalAdditions: number;
  totalDeletions: number;
  files: Array<{
    path: string;
    additions: number;
    deletions: number;
    hunkCount: number;
  }>;
  theme: DesignTokens;
}

export interface TerminalScreenViewModel {
  ptyId: string;
  readOnly: boolean;
  statusLabel: string;
  lines: string[];
  cursor: { row: number; col: number };
  theme: DesignTokens;
}

export interface HostsScreenViewModel {
  statusLabel: string;
  revokeLabel: string;
  hosts: Array<{
    hostId: string;
    label: string;
    fingerprintShort: string;
    sasCode: string;
    pairedAt: string;
  }>;
  theme: DesignTokens;
}

export function buildInboxScreenProps(
  approvals: readonly Approval[],
  locale: Locale = "en",
): InboxScreenViewModel {
  const t = createTranslator(locale);
  return {
    title: t("common.approve"),
    approveLabel: t("common.approve"),
    denyLabel: t("common.deny"),
    pendingCount: approvals.length,
    items: approvals.map((a) => ({
      id: a.id,
      actionKind: a.actionKind,
      summary: a.summary,
      digestPreview: a.digest.slice(0, 12),
      expiresAt: a.expiresAt,
    })),
    theme: tokens,
  };
}

export function buildReviewScreenProps(
  runId: string,
  files: readonly ParsedDiffFile[],
): ReviewScreenViewModel {
  let totalAdditions = 0;
  let totalDeletions = 0;
  const mapped = files.map((f) => {
    totalAdditions += f.additions;
    totalDeletions += f.deletions;
    return {
      path: f.newPath || f.oldPath,
      additions: f.additions,
      deletions: f.deletions,
      hunkCount: f.hunks.length,
    };
  });
  return {
    runId,
    totalAdditions,
    totalDeletions,
    files: mapped,
    theme: tokens,
  };
}

export function buildTerminalScreenProps(
  snapshot: MobilePtyViewState | null,
  locale: Locale = "en",
): TerminalScreenViewModel {
  const t = createTranslator(locale);
  if (!snapshot) {
    return {
      ptyId: "none",
      readOnly: true,
      statusLabel: t("common.offline"),
      lines: [],
      cursor: { row: 0, col: 0 },
      theme: tokens,
    };
  }
  return {
    ptyId: snapshot.ptyId,
    readOnly: snapshot.readOnly,
    statusLabel: snapshot.readOnly ? "Read-only (pty:read)" : "Interactive (pty:write)",
    lines: snapshot.lines,
    cursor: { row: snapshot.cursorRow, col: snapshot.cursorCol },
    theme: tokens,
  };
}

export function buildHostsScreenProps(
  hosts: readonly PairedHostProfile[],
  connected: boolean,
  locale: Locale = "en",
): HostsScreenViewModel {
  const t = createTranslator(locale);
  return {
    statusLabel: connected ? t("common.connected") : t("common.offline"),
    revokeLabel: t("common.revoke"),
    hosts: hosts.map((h) => ({
      hostId: h.hostId,
      label: h.hostLabel,
      fingerprintShort: h.hostFingerprint.slice(0, 16),
      sasCode: h.sasCode,
      pairedAt: h.pairedAt,
    })),
    theme: tokens,
  };
}
