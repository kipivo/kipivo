import assert from "node:assert/strict";
import test from "node:test";
import { encodePairingUri, generateStaticKeyPair, KipivoClient } from "@kipivo/client";
import type { WorkspaceEvent } from "@kipivo/protocol/client";
import {
  applyMobileDeepLink,
  buildHostsScreenProps,
  buildInboxScreenProps,
  buildLiveActivityProjection,
  buildMobileDeepLinkUri,
  buildMobileTabs,
  buildReviewScreenProps,
  buildTerminalScreenProps,
  buildVoiceTaskDraft,
  createMobileShellState,
  MobileCompanionShell,
  MobilePtyController,
  MobileReviewController,
  parseContentFreePushPayload,
  parseMobilePairingQr,
  routeFromPushPayload,
} from "./index.js";

function createMockRpcFetch(options: {
  capabilities: string[];
  onCommand?: (envelope: Record<string, unknown>) => Record<string, unknown>;
  ptySnapshot?: Record<string, unknown> | null;
}): typeof fetch {
  return (async (input, init) => {
    const req = input instanceof Request ? input : new Request(input, init);
    const pathname = new URL(req.url).pathname;
    const rawBody = req.method === "POST" ? await req.text() : "";
    const parsed = rawBody ? (JSON.parse(rawBody) as { json?: Record<string, unknown> }) : {};

    if (pathname.endsWith("/hello")) {
      return new Response(
        JSON.stringify({
          json: {
            protocolVersion: 1,
            minSupportedVersion: 1,
            hostId: "host_mbp_01",
            coreVersion: "0.0.1-canary.0",
            capabilities: options.capabilities,
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }

    if (pathname.endsWith("/pty/snapshot")) {
      return new Response(JSON.stringify({ json: options.ptySnapshot ?? null }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    if (pathname.endsWith("/commands/execute")) {
      const env = parsed.json ?? {};
      const out = options.onCommand
        ? options.onCommand(env)
        : {
            ok: true,
            commandId: String(env.commandId ?? "cmd_1"),
            replayed: false,
            workspaceSeq: 7,
            data: { accepted: true },
          };
      return new Response(JSON.stringify({ json: out }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    return new Response(JSON.stringify({ error: `Unhandled ${pathname}` }), {
      status: 404,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
}

test("parseMobilePairingQr validates Kipivo QR URI and rejects expired tickets", async () => {
  const hostKeys = await generateStaticKeyPair();
  const validUri = encodePairingUri({
    v: 1,
    hostId: "host_mbp_01",
    hostLabel: "Zack MacBook Pro",
    hostStaticPublicKeyBase64: hostKeys.publicKeyBase64,
    hostFingerprint: hostKeys.fingerprint,
    pairingCode: "PAIR-998877",
    relayUrl: "https://api.kipivo.dev/api/relay",
    expiresAt: "2026-12-12T12:00:00.000Z",
  });

  const okRes = parseMobilePairingQr(validUri, Date.parse("2026-12-12T11:00:00.000Z"));
  assert.equal(okRes.ok, true);
  if (okRes.ok) {
    assert.equal(okRes.ticket.hostId, "host_mbp_01");
    assert.equal(okRes.ticket.hostFingerprint, hostKeys.fingerprint);
  }

  const expiredRes = parseMobilePairingQr(validUri, Date.parse("2026-12-12T13:00:00.000Z"));
  assert.equal(expiredRes.ok, false);

  const invalidRes = parseMobilePairingQr("https://evil.example/pair");
  assert.equal(invalidRes.ok, false);
});

test("MobileReviewController tracks approvals, parses diffs for Expo DOM, and sends digest-bound approval + line review steer", async () => {
  const sentCommands: Array<Record<string, unknown>> = [];
  const client = new KipivoClient({
    fetchImpl: createMockRpcFetch({
      capabilities: ["task:read", "approval:respond", "run:steer", "pty:read"],
      onCommand: (env) => {
        sentCommands.push(env);
        return {
          ok: true,
          commandId: String(env.commandId),
          replayed: false,
          workspaceSeq: sentCommands.length,
          data: { status: "ok" },
        };
      },
    }),
    clientKind: "remote",
    clientName: "kipivo-mobile",
    clientVersion: "0.0.1-canary.0",
    deviceId: "dev_iphone_16",
  });

  const controller = new MobileReviewController(client);
  const digest = "a".repeat(64);
  const ev: WorkspaceEvent = {
    eventId: "ev_1",
    workspaceId: "ws_1",
    workspaceSeq: 1,
    at: "2026-12-12T10:00:00.000Z",
    entityType: "approval",
    entityId: "apr_1",
    kind: "approval.requested",
    version: 1,
    payload: {
      approval: {
        id: "apr_1",
        workspaceId: "ws_1",
        runId: "run_1",
        executionId: "exec_1",
        actionKind: "bash",
        summary: "Run pnpm test",
        digest,
        status: "pending",
        expiresAt: "2026-12-12T10:15:00.000Z",
        createdAt: "2026-12-12T10:00:00.000Z",
        version: 1,
      },
    },
  };

  controller.ingestWorkspaceEvents([ev]);
  assert.equal(controller.pendingApprovals.length, 1);

  const apr = controller.pendingApprovals[0]!;
  const aprRes = await controller.respondToApproval({
    workspaceId: "ws_1",
    approval: apr,
    decision: "allow",
    scopeGrant: "once",
  });
  assert.equal(aprRes.ok, true);

  const domMsg = controller.loadUnifiedDiff(
    "run_1",
    [
      "diff --git a/src/login.ts b/src/login.ts",
      "--- a/src/login.ts",
      "+++ b/src/login.ts",
      "@@ -10,2 +10,3 @@",
      " export function login() {",
      "+  return verifyToken();",
      " }",
    ].join("\n"),
  );
  assert.equal(domMsg.type, "render_diff");
  assert.equal(domMsg.files.length, 1);
  assert.equal(domMsg.files[0]?.additions, 1);

  const commentRes = await controller.addLineComment({
    workspaceId: "ws_1",
    runId: "run_1",
    file: "src/login.ts",
    lineStart: 11,
    lineEnd: 11,
    hunkHash: "hunk_login_1",
    body: "Add rate limiting here",
    steerRun: true,
    steerMode: "interrupt",
  });
  assert.equal(commentRes.ok, true);
  assert.equal(sentCommands.length, 2);
  assert.equal((sentCommands[0]?.body as { digest?: string } | undefined)?.digest, digest);
  assert.equal(
    (sentCommands[1]?.body as { type?: string } | undefined)?.type,
    "review.comment.add",
  );
});

test("MobilePtyController defaults to read-only pty:read and enforces explicit pty:write unlock", async () => {
  const readOnlyClient = new KipivoClient({
    fetchImpl: createMockRpcFetch({
      capabilities: ["task:read", "pty:read"],
      ptySnapshot: {
        ptyId: "pty_1",
        cols: 80,
        rows: 24,
        cursorRow: 2,
        cursorCol: 0,
        screenText: "line1\nline2\nREADY",
        seq: 12,
      },
    }),
    clientKind: "remote",
    clientName: "kipivo-mobile",
    clientVersion: "0.0.1-canary.0",
    deviceId: "dev_iphone_16",
  });
  await readOnlyClient.connect();

  const roPty = new MobilePtyController(readOnlyClient);
  const snap = await roPty.fetchSnapshot("pty_1");
  assert.ok(snap);
  assert.equal(snap.readOnly, true);
  assert.deepEqual(snap.lines, ["line1", "line2", "READY"]);

  // Cannot unlock without Host pty:write capability
  assert.equal(roPty.unlockWriteMode(), false);
  const blockedWrite = await roPty.sendInput("ws_1", "pty_1", "ls\n");
  assert.equal(blockedWrite.ok, false);
  if (!blockedWrite.ok) {
    assert.equal(blockedWrite.code, "UNAUTHORIZED_SCOPE");
  }

  // Host grants pty:write, still blocked until explicitly unlocked on mobile UI
  const writableClient = new KipivoClient({
    fetchImpl: createMockRpcFetch({
      capabilities: ["task:read", "pty:read", "pty:write"],
    }),
    clientKind: "remote",
    clientName: "kipivo-mobile",
    clientVersion: "0.0.1-canary.0",
    deviceId: "dev_iphone_16",
  });
  await writableClient.connect();

  const rwPty = new MobilePtyController(writableClient);
  assert.equal((await rwPty.sendInput("ws_1", "pty_1", "ls\n")).ok, false);
  assert.equal(rwPty.unlockWriteMode(), true);
  assert.equal((await rwPty.sendInput("ws_1", "pty_1", "ls\n")).ok, true);
  assert.equal((await rwPty.sendSignal("ws_1", "pty_1", "SIGINT")).ok, true);
});

test("Content-free push validator rejects plaintext leaks and routes deep-links + Live Activity + i18n shell", () => {
  assert.throws(
    () =>
      parseContentFreePushPayload({
        kind: "approval.requested",
        workspaceId: "ws_1",
        approvalId: "apr_1",
        sentAt: "2026-12-12T10:00:00.000Z",
        prompt: "SECRET_USER_PROMPT",
      }),
    /zero-content policy/,
  );

  const valid = parseContentFreePushPayload({
    kind: "approval.requested",
    workspaceId: "ws_1",
    approvalId: "apr_42",
    sentAt: "2026-12-12T10:00:00.000Z",
  });
  const route = routeFromPushPayload(valid);
  assert.deepEqual(route, {
    screen: "approval",
    workspaceId: "ws_1",
    approvalId: "apr_42",
  });
  assert.equal(buildMobileDeepLinkUri(route), "kipivo://workspace/ws_1/approval/apr_42");

  const liveActivity = buildLiveActivityProjection({
    hostLabel: "Mac Studio",
    workspaceId: "ws_1",
    runId: "run_9",
    runStatus: "awaiting_approval",
    pendingApprovalCount: 2,
    startedAtMs: 1_000_000,
    nowMs: 1_045_000,
  });
  assert.equal(liveActivity.elapsedSeconds, 45);
  assert.equal(liveActivity.deepLinkUri, "kipivo://workspace/ws_1/run/run_9");

  const shell = applyMobileDeepLink(createMobileShellState("zh-CN"), route);
  assert.equal(shell.activeTab, "inbox");
  assert.equal(shell.focusedApprovalId, "apr_42");
  const tabs = buildMobileTabs(shell, 3);
  assert.equal(tabs[0]?.label, "批准");
  assert.equal(tabs[0]?.badgeCount, 3);
});

test("Voice task draft redacts secrets and requires confirmation; screen view-models project tokens and i18n", () => {
  const draft = buildVoiceTaskDraft({
    workspaceId: "ws_1",
    projectId: "proj_1",
    rawTranscript: "  Fix OAuth callback and drop API_KEY=supersecretvalue999  ",
  });
  assert.equal(draft.requiresConfirmation, true);
  assert.equal(draft.redactedSecrets, true);
  assert.equal(draft.sanitizedPrompt.includes("supersecretvalue999"), false);
  assert.equal(draft.sanitizedPrompt.includes("[REDACTED]"), true);

  const inboxVm = buildInboxScreenProps([], "zh-CN");
  assert.equal(inboxVm.approveLabel, "批准");
  assert.equal(inboxVm.pendingCount, 0);

  const reviewVm = buildReviewScreenProps("run_1", [
    { oldPath: "a.ts", newPath: "a.ts", additions: 5, deletions: 2, hunks: [] },
  ]);
  assert.equal(reviewVm.totalAdditions, 5);
  assert.equal(reviewVm.totalDeletions, 2);

  const termVm = buildTerminalScreenProps(null, "en");
  assert.equal(termVm.readOnly, true);
  assert.equal(termVm.statusLabel, "Offline");

  const hostsVm = buildHostsScreenProps(
    [
      {
        hostId: "host_1",
        hostLabel: "Mac Studio",
        hostStaticPublicKeyBase64: "pub",
        hostFingerprint: "abcdef0123456789abcdef",
        relayUrl: "https://api.kipivo.dev/api/relay",
        sasCode: "123-456",
        pairedAt: "2026-12-12T00:00:00.000Z",
      },
    ],
    true,
    "zh-CN",
  );
  assert.equal(hostsVm.statusLabel, "已连接");
  assert.equal(hostsVm.hosts[0]?.sasCode, "123-456");
});

test("changing language updates the current mobile screens without resetting navigation", () => {
  const shell = new MobileCompanionShell();
  shell.selectTab("terminal");
  assert.equal(shell.snapshot().terminal.statusLabel, "Read-only (pty:read)");
  shell.setLocale("zh-CN");
  const next = shell.snapshot();
  assert.equal(next.shell.activeTab, "terminal");
  assert.equal(next.terminal.statusLabel, "只读 (pty:read)");
  assert.equal(next.inbox.denyLabel, "拒绝");
  assert.equal(next.hosts.statusLabel, "离线");
  assert.equal(buildMobileTabs(next.shell, 0)[2]?.label, "终端");
  shell.setLocale("en");
  assert.equal(shell.snapshot().hosts.statusLabel, "Offline");
});

test("push navigation drops unrelated focus and never fabricates a run link", () => {
  const phone = new MobileCompanionShell();
  const sentAt = new Date().toISOString();
  phone.handleIncomingPush({ kind: "run.completed", workspaceId: "ws_A", runId: "run_A", sentAt });
  phone.setDiffContext("run_A", [
    { oldPath: "a", newPath: "a", additions: 1, deletions: 0, hunks: [] },
  ]);
  phone.handleIncomingPush({
    kind: "approval.requested",
    workspaceId: "ws_B",
    approvalId: "apr_B",
    sentAt,
  });
  const next = phone.snapshot();
  assert.equal(next.shell.focusedRunId, null);
  assert.deepEqual(next.review.files, []);
  assert.equal(next.liveActivity, null);
  phone.handleIncomingPush({ kind: "run.completed", workspaceId: "ws_B", runId: "run_B", sentAt });
  assert.equal(phone.snapshot().shell.focusedApprovalId, null);
});
