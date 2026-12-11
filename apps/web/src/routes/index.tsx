import { AUTH_ROUTES } from "@kipivo/auth";
import { tokens } from "@kipivo/ui/tokens";
import { Badge, Button, Panel } from "@kipivo/ui/web";
import { createFileRoute, Link } from "@tanstack/react-router";

export const Route = createFileRoute("/")({
  component: LandingPage,
});

function LandingPage() {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "28px" }}>
      <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
        <Badge tone="success">Zero Cloud Source Storage</Badge>
        <h1 style={{ fontSize: "40px", lineHeight: 1.12, margin: 0 }}>
          Your machine is the authority.
          <br />
          Agents work locally, you steer from anywhere.
        </h1>
        <p style={{ color: tokens.color.textSecondary, fontSize: "16px", maxWidth: "660px" }}>
          Kipivo runs Core, SQLite, persistent PTYs, isolated Git worktrees, and pi-powered coding
          agents directly on your laptop or 64-core host. This SSR web portal handles marketing,
          account sign-in, native PKCE callbacks, and lost-device revocation.
        </p>
        <div style={{ display: "flex", gap: "12px" }}>
          <Link to={AUTH_ROUTES.signUp} style={{ textDecoration: "none" }}>
            <Button variant="primary">Get Started</Button>
          </Link>
          <Link to={AUTH_ROUTES.signIn} style={{ textDecoration: "none" }}>
            <Button variant="secondary">Sign In to Manage Devices</Button>
          </Link>
        </div>
      </div>

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))",
          gap: "16px",
        }}
      >
        <Panel title="Local Authority">
          <p style={{ margin: 0, color: tokens.color.textSecondary, fontSize: "13px" }}>
            Works completely offline with Node 24 built-in SQLite + FTS5 and Rust worktree
            isolation.
          </p>
        </Panel>
        <Panel title="Native Key Security">
          <p style={{ margin: 0, color: tokens.color.textSecondary, fontSize: "13px" }}>
            E2EE private keys stay exclusively inside native OS keystores on Desktop, CLI, and
            Mobile—never in browser storage.
          </p>
        </Panel>
        <Panel title="Digest-Bound Approvals">
          <p style={{ margin: 0, color: tokens.color.textSecondary, fontSize: "13px" }}>
            Every risky shell command, kernel path edit, and skill script requires SHA-256
            digest-verified approval.
          </p>
        </Panel>
      </div>
    </div>
  );
}
