import { startNativeBrowserAuth } from "@kipivo/auth/client";
import { createTauriBridgeFetch, KipivoClient, type TauriBridgeInvoke } from "@kipivo/client";
import { applyApprovalEvent, createApprovalInbox } from "@kipivo/features/approvals";
import {
  closePane,
  createCockpitState,
  selectTab,
  splitPane,
  type CockpitState,
} from "@kipivo/features/cockpit";
import {
  ApprovalBanner,
  CockpitLayoutView,
  DiffReviewPane,
  PtyTerminalPane,
} from "@kipivo/features/cockpit/web";
import { parseUnifiedDiff } from "@kipivo/features/diff";
import type { Approval, Workspace } from "@kipivo/protocol/domain";
import { tokens } from "@kipivo/ui/tokens";
import { Badge, Button, Input, StatusDot } from "@kipivo/ui/web";
import { createFileRoute } from "@tanstack/react-router";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useMemo, useState } from "react";

export const Route = createFileRoute("/")({
  component: DesktopCockpitPage,
});

const SAMPLE_DIFF = [
  "diff --git a/src/runner.ts b/src/runner.ts",
  "--- a/src/runner.ts",
  "+++ b/src/runner.ts",
  "@@ -1,3 +1,4 @@",
  " export function startLocalRun() {",
  "-  return 'pending';",
  "+  return 'running-in-isolated-worktree';",
  "+  // verified by base_sha .kipivo.toml",
  " }",
].join("\n");

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function DesktopCockpitPage() {
  const [connected, setConnected] = useState(false);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string | null>(null);
  const [promptInput, setPromptInput] = useState("");
  const [ptyScreen, setPtyScreen] = useState("");
  const [authBanner, setAuthBanner] = useState<string | null>(null);
  const [inbox, setInbox] = useState(() => createApprovalInbox());
  const [cockpit, setCockpit] = useState<CockpitState>(() => {
    const base = createCockpitState([
      { id: "tab_chat", kind: "chat", title: "Agent Chat", resourceId: "run_active" },
      { id: "tab_pty", kind: "pty", title: "Persistent PTY", resourceId: "pty_active" },
    ]);
    return splitPane(base, "pane_root", "horizontal", "pane_diff", {
      id: "tab_diff",
      kind: "diff",
      title: "Worktree Diff",
      resourceId: "run_active",
    });
  });

  const client = useMemo(() => {
    const bridgeInvoke: TauriBridgeInvoke = (command, args) => invoke(command, args);
    const fetchImpl = isTauriRuntime() ? createTauriBridgeFetch(bridgeInvoke) : globalThis.fetch;
    return new KipivoClient({
      fetchImpl,
      clientKind: "local",
      clientName: "kipivo-desktop",
      clientVersion: "0.0.1-canary.0",
      deviceId: "host-local-desktop",
    });
  }, []);

  const parsedDiff = useMemo(() => parseUnifiedDiff(SAMPLE_DIFF), []);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    void (async () => {
      try {
        await client.connect();
        setConnected(true);
        const list = await client.rpc.workspaces.list();
        setWorkspaces(list);
        if (list[0]) {
          setActiveWorkspaceId(list[0].id);
          const events = await client.catchUpWorkspace(list[0].id);
          setInbox((prev) => events.reduce((acc, ev) => applyApprovalEvent(acc, ev), prev));
        }
      } catch {
        setConnected(false);
      }
    })();
  }, [client]);

  async function handleBrowserSignIn() {
    const pending = await startNativeBrowserAuth({
      webOrigin: "http://localhost:5173",
      surface: "desktop",
    });
    setAuthBanner(`Open browser to complete Cloud sign-in: ${pending.authorizeUrl}`);
  }

  async function handleApprovalRespond(approval: Approval, decision: "allow" | "deny") {
    if (!activeWorkspaceId) return;
    await client.sendCommand({
      workspaceId: activeWorkspaceId,
      expectedVersion: approval.version,
      body: {
        type: "approval.respond",
        approvalId: approval.id,
        decision,
        digest: approval.digest,
      },
    });
    const events = await client.catchUpWorkspace(activeWorkspaceId);
    setInbox((prev) => events.reduce((acc, ev) => applyApprovalEvent(acc, ev), prev));
  }

  return (
    <div
      style={{
        height: "100vh",
        display: "flex",
        flexDirection: "column",
        background: tokens.color.bgCanvas,
        color: tokens.color.textPrimary,
        fontFamily: tokens.font.sans,
      }}
    >
      <header
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          padding: "10px 16px",
          borderBottom: `1px solid ${tokens.color.borderSubtle}`,
          background: tokens.color.bgSurface,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
          <strong>Kipivo Cockpit</strong>
          <Badge tone={connected ? "success" : "neutral"}>
            <StatusDot active={connected} />
            {connected ? "Local Core UDS Connected" : "Local SSR Preview"}
          </Badge>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
          <Button size="sm" variant="secondary" onClick={() => void handleBrowserSignIn()}>
            Sign In (Cloud)
          </Button>
        </div>
      </header>

      {authBanner && (
        <div
          style={{
            padding: "8px 16px",
            background: tokens.color.bgElevated,
            borderBottom: `1px solid ${tokens.color.borderSubtle}`,
            fontSize: "12px",
            color: tokens.color.accent,
            wordBreak: "break-all",
          }}
        >
          {authBanner}
        </div>
      )}

      {inbox.pending.length > 0 && (
        <div style={{ padding: "8px 16px", display: "flex", flexDirection: "column", gap: "8px" }}>
          {inbox.pending.map((apr) => (
            <ApprovalBanner
              key={apr.id}
              approval={apr}
              onRespond={(a, d) => void handleApprovalRespond(a, d)}
            />
          ))}
        </div>
      )}

      <div style={{ flex: 1, display: "flex", minHeight: 0, gap: "10px", padding: "10px" }}>
        <aside
          style={{
            width: "220px",
            background: tokens.color.bgSurface,
            border: `1px solid ${tokens.color.borderSubtle}`,
            borderRadius: tokens.radius.md,
            padding: "10px",
            display: "flex",
            flexDirection: "column",
            gap: "8px",
          }}
        >
          <span style={{ fontSize: "11px", fontWeight: 700, color: tokens.color.textMuted }}>
            HOSTS & WORKSPACES
          </span>
          <Badge tone="accent">This Computer (Local Core)</Badge>
          {workspaces.length === 0 ? (
            <span style={{ fontSize: "12px", color: tokens.color.textSecondary }}>
              Start `kipivo serve` to bind local workspaces over UDS.
            </span>
          ) : (
            workspaces.map((ws) => (
              <Button
                key={ws.id}
                size="sm"
                variant={ws.id === activeWorkspaceId ? "primary" : "ghost"}
                style={{ textAlign: "left" }}
                onClick={() => setActiveWorkspaceId(ws.id)}
              >
                {ws.name}
              </Button>
            ))
          )}
        </aside>

        <section style={{ flex: 1, display: "flex", minWidth: 0, minHeight: 0 }}>
          <CockpitLayoutView
            node={cockpit.root}
            focusedPaneId={cockpit.focusedPaneId}
            onSelectTab={(paneId, tabId) => setCockpit((s) => selectTab(s, paneId, tabId))}
            onSplitPane={(paneId, dir) =>
              setCockpit((s) =>
                splitPane(s, paneId, dir, `pane_${Date.now()}`, {
                  id: `tab_${Date.now()}`,
                  kind: "pty",
                  title: "Terminal",
                  resourceId: "pty_new",
                }),
              )
            }
            onClosePane={(paneId) => setCockpit((s) => closePane(s, paneId))}
            renderTabContent={(tab) => {
              if (tab.kind === "pty") {
                return (
                  <PtyTerminalPane
                    ptyId={tab.resourceId}
                    screenText={ptyScreen}
                    onSendCommand={(cmd) => setPtyScreen((prev) => `${prev}$ ${cmd}`)}
                  />
                );
              }
              if (tab.kind === "diff") {
                return <DiffReviewPane files={parsedDiff} />;
              }
              return (
                <div
                  style={{ display: "flex", flexDirection: "column", gap: "10px", height: "100%" }}
                >
                  <div style={{ flex: 1, color: tokens.color.textSecondary, fontSize: "13px" }}>
                    Ready to dispatch isolated worktree runs via local Kipivo Core + pi harness.
                  </div>
                  <div style={{ display: "flex", gap: "8px" }}>
                    <Input
                      placeholder="Describe a task for this worktree..."
                      value={promptInput}
                      onChange={(e) => setPromptInput(e.target.value)}
                    />
                    <Button variant="primary" disabled={!promptInput.trim()}>
                      Run
                    </Button>
                  </div>
                </div>
              );
            }}
          />
        </section>
      </div>
    </div>
  );
}
