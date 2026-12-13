import { useTranslations } from "@kipivo/i18n/web";
import { AUTH_ROUTES } from "@kipivo/auth";
import { Badge, CtaBanner, FeatureBento, HeroSection } from "@kipivo/ui/web";
import { createFileRoute, useNavigate } from "@tanstack/react-router";

export const Route = createFileRoute("/")({
  component: LandingPage,
});

function LandingPage() {
  const t = useTranslations();
  const navigate = useNavigate();

  return (
    <div className="flex flex-col gap-16">
      <HeroSection
        badge={t("home.badge")}
        title={t("home.title")}
        description={t("home.description")}
        installCommand="curl -fsSL https://kipivo.com/install.sh | sh"
        primaryLabel={t("common.signUp")}
        secondaryLabel={t("common.signIn")}
        onPrimaryClick={() => void navigate({ to: AUTH_ROUTES.signUp })}
        onSecondaryClick={() => void navigate({ to: AUTH_ROUTES.signIn })}
        preview={
          <div className="overflow-hidden rounded-panel border border-border bg-card shadow-card">
            <div className="flex items-center justify-between border-b border-border bg-sidebar px-4 py-2.5 text-xs">
              <div className="flex items-center gap-2">
                <Badge tone="success" dot live>
                  {t("home.previewCore")}
                </Badge>
                <Badge tone="neutral">{t("home.previewRunner")}</Badge>
              </div>
              <Badge tone="info">{t("home.previewApproval")}</Badge>
            </div>
            <div className="grid gap-3 p-4 font-mono text-xs sm:grid-cols-3">
              <div className="rounded-control border border-border bg-background p-3">
                <div className="text-[11px] text-muted-foreground">core.db · WAL</div>
                <div className="mt-1 font-sans text-sm font-semibold text-foreground">
                  {t("home.local")}
                </div>
                <div className="mt-1.5 text-[11px] text-success">0 ms · FTS5 ready</div>
              </div>
              <div className="rounded-control border border-border bg-background p-3">
                <div className="text-[11px] text-muted-foreground">kipivod · PTY</div>
                <div className="mt-1 font-sans text-sm font-semibold text-foreground">
                  {t("home.worktrees")}
                </div>
                <div className="mt-1.5 text-[11px] text-accent-foreground">
                  base_sha · 1..64 slots
                </div>
              </div>
              <div className="rounded-control border border-border bg-background p-3">
                <div className="text-[11px] text-muted-foreground">PolicyEngine</div>
                <div className="mt-1 font-sans text-sm font-semibold text-foreground">
                  {t("home.approvals")}
                </div>
                <div className="mt-1.5 text-[11px] text-info">Noise XX / IK</div>
              </div>
            </div>
            <div className="border-t border-border bg-muted/35 px-4 py-2 text-[11px] text-muted-foreground">
              {t("home.previewSummary")}
            </div>
          </div>
        }
      />

      <FeatureBento
        eyebrow={t("home.architecture")}
        title={t("home.heading")}
        subtitle={t("home.subtitle")}
        items={[
          {
            id: "local-authority",
            eyebrow: "SQLite WAL + FTS5",
            title: t("home.local"),
            description: t("home.localText"),
            span: "wide",
            metric: "0 ms",
            metricLabel: t("home.cloud"),
          },
          {
            id: "native-keys",
            eyebrow: "Noise XX / IK",
            title: t("home.keys"),
            description: t("home.keysText"),
          },
          {
            id: "digest-approvals",
            eyebrow: "PolicyEngine",
            title: t("home.approvals"),
            description: t("home.approvalsText"),
          },
          {
            id: "runner-pty",
            eyebrow: "Rust kipivod",
            title: t("home.worktrees"),
            description: t("home.worktreesText"),
            span: "wide",
            metric: "1..64",
            metricLabel: t("home.slots"),
          },
        ]}
      />

      <CtaBanner
        title={t("home.ctaTitle")}
        description={t("home.ctaDescription")}
        primaryLabel={t("home.ctaPrimary")}
        secondaryLabel={t("home.ctaSecondary")}
        onPrimaryClick={() => void navigate({ to: "/download" })}
        onSecondaryClick={() => void navigate({ to: AUTH_ROUTES.signUp })}
      />
    </div>
  );
}
