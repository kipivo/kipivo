import { Badge, Button, Panel } from "@kipivo/ui/web";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";

export const Route = createFileRoute("/download")({
  component: DownloadPage,
});

const DELIVERABLES = [
  {
    id: "desktop-macos",
    title: "Kipivo Desktop (macOS)",
    badge: "Tauri 2 · Hardened Runtime",
    description:
      "Bundled Node 24 Core + Rust kipivod sidecar over local UDS (0600, zero TCP) with tray keep-alive and recursive split-pane Cockpit.",
    command: "brew install --cask kipivo\n# Or build from source:\npnpm --filter desktop build",
  },
  {
    id: "desktop-windows",
    title: "Kipivo Desktop (Windows)",
    badge: "Tauri 2 · Named Pipe",
    description:
      "Uses user-DACL Windows Named Pipe IPC and Job Object process-group cleanup on explicit shutdown.",
    command: "winget install Kipivo.Desktop",
  },
  {
    id: "host-runtime",
    title: "Bare-Metal Host Runtime (macOS / Linux)",
    badge: "1..64 Concurrent Worktrees",
    description:
      "Installs kipivo CLI + Rust kipivod + systemd --user / launchd service unit for high-concurrency remote worktree execution.",
    command: "curl -fsSL https://kipivo.com/install.sh | sh && kipivo daemon install",
  },
  {
    id: "mobile",
    title: "Kipivo Mobile Companion (iOS / Android)",
    badge: "Noise XX/IK · Zero-Content Push",
    description:
      "QR pairing, digest-bound approval inbox, line-level diff review steer, read-only PTY snapshots, and iOS Live Activities.",
    command: "kipivo host pair   # Scan the generated kipivo://pair?... QR from Kipivo Mobile",
  },
] as const;

function DownloadPage() {
  const [copiedId, setCopiedId] = useState<string | null>(null);

  function handleCopy(id: string, command: string) {
    void navigator.clipboard?.writeText(command).then(() => {
      setCopiedId(id);
      setTimeout(() => {
        setCopiedId((current) => (current === id ? null : current));
      }, 2000);
    });
  }

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-foreground">Download Kipivo</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Run Kipivo Core locally on macOS, Windows, or 64-core Linux servers with zero cloud
          dependency.
        </p>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        {DELIVERABLES.map((item) => (
          <Panel
            key={item.id}
            title={item.title}
            description={item.description}
            actions={<Badge tone="info">{item.badge}</Badge>}
          >
            <div className="relative rounded-md border border-border bg-muted/40 p-3 pr-20">
              <pre className="whitespace-pre-wrap break-all font-mono text-xs leading-relaxed text-foreground">
                {item.command}
              </pre>
              <Button
                size="sm"
                variant="secondary"
                className="absolute top-2 right-2"
                onClick={() => handleCopy(item.id, item.command)}
              >
                {copiedId === item.id ? "Copied ✓" : "Copy"}
              </Button>
            </div>
          </Panel>
        ))}
      </div>
    </div>
  );
}
