import { startNativeBrowserAuth, type PendingNativeBrowserAuth } from "@kipivo/auth/client";
import type { ParsedDiffFile } from "@kipivo/features/diff";
import type { Approval } from "@kipivo/protocol/domain";
import type { Locale } from "@kipivo/i18n";
import {
  applyMobileDeepLink,
  createMobileShellState,
  type MobileShellState,
  type MobileTabId,
} from "./navigation.js";
import {
  buildLiveActivityProjection,
  parseContentFreePushPayload,
  routeFromPushPayload,
  type LiveActivityProjection,
} from "./notifications.js";
import { parseMobilePairingQr, type PairedHostProfile } from "./pairing.js";
import type { MobilePtyViewState } from "./pty.js";
import {
  buildHostsScreenProps,
  buildInboxScreenProps,
  buildReviewScreenProps,
  buildTerminalScreenProps,
  type HostsScreenViewModel,
  type InboxScreenViewModel,
  type ReviewScreenViewModel,
  type TerminalScreenViewModel,
} from "./screens.js";
import { buildVoiceTaskDraft, type VoiceTaskDraft } from "./voice.js";

export interface MobileCompanionSnapshot {
  shell: MobileShellState;
  activeHostId: string | null;
  inbox: InboxScreenViewModel;
  review: ReviewScreenViewModel;
  terminal: TerminalScreenViewModel;
  hosts: HostsScreenViewModel;
  liveActivity: LiveActivityProjection | null;
}

/**
 * Unified Expo/React Native Companion runtime shell combining Cloud PKCE sign-in,
 * Noise XX QR host pairing, Inbox approvals, Diff review, read-only/unlock PTY,
 * content-free push deep-link routing, and redacted voice task drafts.
 */
export class MobileCompanionShell {
  #shell: MobileShellState;
  #hosts: PairedHostProfile[] = [];
  #activeHostId: string | null = null;
  #approvals: Approval[] = [];
  #diffRunId = "run_active";
  #diffFiles: ParsedDiffFile[] = [];
  #ptyState: MobilePtyViewState | null = {
    ptyId: "pty_active",
    readOnly: true,
    lines: [],
    cols: 80,
    rows: 24,
    cursorRow: 0,
    cursorCol: 0,
    seq: 0,
  };
  #liveActivity: LiveActivityProjection | null = null;

  constructor(options: { locale?: Locale } = {}) {
    this.#shell = createMobileShellState(options.locale);
  }

  setLocale(locale: Locale): void {
    this.#shell = { ...this.#shell, locale };
  }

  async beginCloudSignIn(webOrigin = "https://kipivo.com"): Promise<PendingNativeBrowserAuth> {
    return await startNativeBrowserAuth({
      webOrigin,
      surface: "mobile",
      redirectUri: "kipivo://auth/callback",
    });
  }

  inspectPairingQr(qrUri: string, nowMs = Date.now()) {
    return parseMobilePairingQr(qrUri, nowMs);
  }

  addPairedHost(profile: PairedHostProfile): void {
    this.#hosts = [...this.#hosts.filter((h) => h.hostId !== profile.hostId), profile];
    this.#activeHostId ??= profile.hostId;
  }

  selectTab(tab: MobileTabId): void {
    this.#shell = { ...this.#shell, activeTab: tab };
  }

  setApprovals(approvals: readonly Approval[]): void {
    this.#approvals = [...approvals];
  }

  setDiffContext(runId: string, files: readonly ParsedDiffFile[]): void {
    this.#diffRunId = runId;
    this.#diffFiles = [...files];
  }

  setPtyState(state: MobilePtyViewState): void {
    this.#ptyState = state;
  }

  handleIncomingPush(rawPayload: unknown): { handled: boolean; activeTab: MobileTabId } {
    const parsed = parseContentFreePushPayload(rawPayload);
    const route = routeFromPushPayload(parsed);
    const workspaceChanged = this.#shell.activeWorkspaceId !== parsed.workspaceId;
    if (workspaceChanged) {
      this.#approvals = [];
      this.#ptyState = null;
    }
    if (workspaceChanged || (parsed.runId && parsed.runId !== this.#diffRunId)) {
      this.#diffRunId = parsed.runId ?? "run_active";
      this.#diffFiles = [];
    }
    this.#shell = applyMobileDeepLink(this.#shell, route);
    const activeHost = this.#hosts.find((h) => h.hostId === this.#activeHostId);
    this.#liveActivity = parsed.runId
      ? buildLiveActivityProjection({
          hostLabel: activeHost?.hostLabel ?? "Kipivo Host",
          workspaceId: parsed.workspaceId,
          runId: parsed.runId,
          runStatus:
            parsed.kind === "approval.requested"
              ? "awaiting_approval"
              : parsed.kind === "run.failed"
                ? "failed"
                : parsed.kind === "run.completed"
                  ? "succeeded"
                  : "running",
          pendingApprovalCount: this.#approvals.length,
          startedAtMs: Date.parse(parsed.sentAt) || Date.now(),
        })
      : null;
    return { handled: true, activeTab: this.#shell.activeTab };
  }

  createVoiceDraft(input: {
    workspaceId: string;
    projectId: string;
    rawTranscript: string;
  }): VoiceTaskDraft {
    return buildVoiceTaskDraft(input);
  }

  snapshot(): MobileCompanionSnapshot {
    return {
      shell: this.#shell,
      activeHostId: this.#activeHostId,
      inbox: buildInboxScreenProps(this.#approvals, this.#shell.locale),
      review: buildReviewScreenProps(this.#diffRunId, this.#diffFiles),
      terminal: buildTerminalScreenProps(this.#ptyState, this.#shell.locale),
      hosts: buildHostsScreenProps(this.#hosts, this.#activeHostId !== null, this.#shell.locale),
      liveActivity: this.#liveActivity,
    };
  }
}
