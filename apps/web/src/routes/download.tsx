import { Badge, Panel } from "@kipivo/ui/web";
import { createFileRoute } from "@tanstack/react-router";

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
    command: "brew install --cask kipivo # or build via pnpm --filter desktop build",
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
    title: "Bare-Metal Host Runtime (Linux / 64-core)",
    badge: "1..64 Concurrent Worktrees",
    description:
      "Installs kipivo CLI + Rust kipivod + systemd --user / launchd service unit for high-concurrency remote worktree execution.",
    command: "curl -fsSL https://kipivo.dev/install.sh | sh && kipivo daemon install",
  },
  {
    id: "mobile",
    title: "Kipivo Mobile Companion (iOS / Android)",
    badge: "Noise XX/IK · Zero-Content Push",
    description:
      "QR pairing, digest-bound approval inbox, line-level diff review steer, read-only PTY snapshots, and iOS Live Activities.",
    command: "Scan Host QR code (kipivo://pair?ticket=...) from Kipivo Mobile",
  },
] as const;

function DownloadPage() {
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
            <pre className="overflow-x-auto rounded-md border border-border bg-muted/40 p-2.5 font-mono text-xs text-foreground">
              {item.command}
            </pre>
          </Panel>
        ))}
      </div>
    </div>
  );
}
