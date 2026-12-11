import { AUTH_ROUTES } from "@kipivo/auth";
import { FeatureBento, HeroSection } from "@kipivo/ui/web";
import { createFileRoute, useNavigate } from "@tanstack/react-router";

export const Route = createFileRoute("/")({
  component: LandingPage,
});

function LandingPage() {
  const navigate = useNavigate();

  return (
    <div className="flex flex-col gap-12">
      <HeroSection
        badge="Local-first · Zero Cloud Source Storage"
        title="Your machine is the authority. Agents run locally, you steer from anywhere."
        description="Kipivo runs Core, Node 24 SQLite + FTS5, persistent PTYs, isolated Git worktrees, and pi-powered agents directly on your laptop or 64-core host."
        installCommand="curl -fsSL https://kipivo.dev/install.sh | sh"
        primaryLabel="Create Account"
        secondaryLabel="Sign In"
        onPrimaryClick={() => void navigate({ to: AUTH_ROUTES.signUp })}
        onSecondaryClick={() => void navigate({ to: AUTH_ROUTES.signIn })}
      />

      <FeatureBento
        eyebrow="Architecture"
        title="Built for offline authority and native-key security"
        subtitle="The web portal handles marketing, account sign-in, native PKCE callbacks, and lost-device revocation—never touching your E2EE keys or workspace files."
        items={[
          {
            id: "local-authority",
            eyebrow: "SQLite WAL + FTS5",
            title: "Offline Local Core",
            description:
              "Single-writer local SQLite with CQRS-Lite transactions, built-in full-text search, and online backups.",
            span: "wide",
            metric: "0 ms",
            metricLabel: "Cloud dependency for local loops",
          },
          {
            id: "native-keys",
            eyebrow: "Noise XX / IK",
            title: "Native Keystore Only",
            description:
              "All E2EE private keys stay in macOS Keychain, Windows Credential Manager, iOS Keychain, and Android Keystore.",
          },
          {
            id: "digest-approvals",
            eyebrow: "PolicyEngine",
            title: "Digest-Bound Approvals",
            description:
              "Risky shell commands, L3 kernel edits, and skill scripts pause for SHA-256 digest verification.",
          },
          {
            id: "runner-pty",
            eyebrow: "Rust kipivod",
            title: "Worktrees + Persistent PTY",
            description:
              "base_sha .kipivo.toml verification, headless VT screen snapshots, and up to 64 parallel bare-metal slots.",
            span: "wide",
            metric: "1..64",
            metricLabel: "Concurrent worktree slots",
          },
        ]}
      />
    </div>
  );
}
