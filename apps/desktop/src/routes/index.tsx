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
import { Badge, Button, ChatComposer } from "@kipivo/ui/web";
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
  const [messages, setMessages] = useState<string[]>([
    "Kipivo Core + pi harness ready. Dispatch tasks to isolated Git worktrees.",
  ]);
  const [ptyScreen, setPtyScreen] = useState("$ kipivod --max-concurrency 8\nPTY ready.\n");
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
      webOrigin: "http://localhost:3000",
      surface: "desktop",
    });
    setAuthBanner(`Open browser to complete Cloud sign-in: ${pending.authorizeUrl}`);
  }

  async function handleApprovalRespond(
    approval: Approval,
    decision: "allow" | "deny",
    always?: boolean,
  ) {
    if (!activeWorkspaceId) return;
    await client.sendCommand({
      workspaceId: activeWorkspaceId,
      expectedVersion: approval.version,
      body: {
        type: "approval.respond",
        approvalId: approval.id,
        decision,
        digest: approval.digest,
        scopeGrant: always ? "run" : "once",
      },
    });
    const events = await client.catchUpWorkspace(activeWorkspaceId);
    setInbox((prev) => events.reduce((acc, ev) => applyApprovalEvent(acc, ev), prev));
  }

  return (
    <div className="flex h-screen flex-col bg-background text-foreground">
      <header className="flex items-center justify-between border-b border-border bg-card px-4 py-2.5">
        <div className="flex items-center gap-3">
          <strong className="text-sm font-semibold">Kipivo Cockpit</strong>
          <Badge tone={connected ? "success" : "neutral"} dot live={connected}>
            {connected ? "Local Core UDS Connected" : "Local SSR Preview"}
          </Badge>
        </div>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="secondary" onClick={() => void handleBrowserSignIn()}>
            Sign In (Cloud)
          </Button>
        </div>
      </header>

      {authBanner && (
        <div className="border-b border-border bg-muted/40 px-4 py-2 text-xs break-all text-primary">
          {authBanner}
        </div>
      )}

      {inbox.pending.length > 0 && (
        <div className="flex flex-col gap-2 px-4 pt-2">
          {inbox.pending.map((apr) => (
            <ApprovalBanner
              key={apr.id}
              approval={apr}
              onRespond={(a, d, always) => void handleApprovalRespond(a, d, always)}
            />
          ))}
        </div>
      )}

      <div className="flex min-h-0 flex-1 gap-2.5 p-2.5">
        <aside className="flex w-56 shrink-0 flex-col gap-2 rounded-lg border border-border bg-card p-3">
          <span className="text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
            Hosts & Workspaces
          </span>
          <Badge tone="info" dot>
            This Computer (Local Core)
          </Badge>
          {workspaces.length === 0 ? (
            <span className="text-xs text-muted-foreground">
              Start `kipivo serve` to bind local workspaces over UDS.
            </span>
          ) : (
            workspaces.map((ws) => (
              <Button
                key={ws.id}
                size="sm"
                variant={ws.id === activeWorkspaceId ? "primary" : "ghost"}
                className="justify-start"
                onClick={() => setActiveWorkspaceId(ws.id)}
              >
                {ws.name}
              </Button>
            ))
          )}
        </aside>

        <section className="flex min-h-0 min-w-0 flex-1">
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
                <div className="flex h-full flex-col gap-3">
                  <div className="flex flex-1 flex-col gap-2 overflow-auto text-sm text-muted-foreground">
                    {messages.map((line, i) => (
                      <div
                        key={i}
                        className="rounded-md border border-border bg-muted/20 px-3 py-2"
                      >
                        {line}
                      </div>
                    ))}
                  </div>
                  <ChatComposer
                    value={promptInput}
                    onValueChange={setPromptInput}
                    placeholder="Describe a task for this isolated worktree..."
                    onSend={(message, { model }) => {
                      setMessages((prev) => [...prev, `[${model}] ${message}`]);
                      setPromptInput("");
                    }}
                  />
                </div>
              );
            }}
          />
        </section>
      </div>
    </div>
  );
}
