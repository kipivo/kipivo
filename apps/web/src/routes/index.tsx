import { useTranslations } from "@kipivo/i18n/web";
import { AUTH_ROUTES } from "@kipivo/auth";
import { Badge, Button, FeatureBento, HeroSection } from "@kipivo/ui/web";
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
        primaryLabel={t("home.ctaPrimary")}
        secondaryLabel={t("common.signUp")}
        onPrimaryClick={() => void navigate({ to: "/download" })}
        onSecondaryClick={() => void navigate({ to: AUTH_ROUTES.signUp })}
        preview={
          <div className="overflow-hidden rounded-panel border border-border bg-card shadow-card">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-sidebar px-4 py-2.5 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone="success" dot>
                  {t("home.previewCore")}
                </Badge>
                <Badge tone="neutral">{t("home.previewRunner")}</Badge>
              </div>
              <Badge tone="info">{t("home.previewApproval")}</Badge>
            </div>
            <div className="grid gap-3 p-4 text-xs sm:grid-cols-3">
              <div className="rounded-control border border-border bg-background p-3">
                <div className="text-[11px] text-muted-foreground">
                  {t("home.previewLocalTitle")}
                </div>
                <div className="mt-1 text-sm font-semibold text-foreground">{t("home.local")}</div>
                <div className="mt-1.5 text-[11px] text-success">{t("home.previewLocalMeta")}</div>
              </div>
              <div className="rounded-control border border-border bg-background p-3">
                <div className="text-[11px] text-muted-foreground">
                  {t("home.previewWorktreeTitle")}
                </div>
                <div className="mt-1 text-sm font-semibold text-foreground">
                  {t("home.worktrees")}
                </div>
                <div className="mt-1.5 text-[11px] text-accent-foreground">
                  {t("home.previewWorktreeMeta")}
                </div>
              </div>
              <div className="rounded-control border border-border bg-background p-3">
                <div className="text-[11px] text-muted-foreground">
                  {t("home.previewGuardTitle")}
                </div>
                <div className="mt-1 text-sm font-semibold text-foreground">
                  {t("home.approvals")}
                </div>
                <div className="mt-1.5 text-[11px] text-info">{t("home.previewGuardMeta")}</div>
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
            eyebrow: t("home.previewLocalTitle"),
            title: t("home.local"),
            description: t("home.localText"),
            span: "wide",
            metric: "0 ms",
            metricLabel: t("home.cloud"),
          },
          {
            id: "native-keys",
            eyebrow: t("home.previewGuardMeta"),
            title: t("home.keys"),
            description: t("home.keysText"),
          },
          {
            id: "digest-approvals",
            eyebrow: t("home.previewGuardTitle"),
            title: t("home.approvals"),
            description: t("home.approvalsText"),
          },
          {
            id: "runner-pty",
            eyebrow: t("home.previewWorktreeTitle"),
            title: t("home.worktrees"),
            description: t("home.worktreesText"),
            span: "wide",
            metric: "1..64",
            metricLabel: t("home.slots"),
          },
        ]}
      />

      <section className="rounded-panel border border-border bg-card px-6 py-10 shadow-card sm:px-10 sm:py-12">
        <div className="mx-auto flex max-w-2xl flex-col items-center text-center">
          <h2 className="text-2xl font-semibold tracking-tight text-balance text-foreground sm:text-3xl">
            {t("home.ctaTitle")}
          </h2>
          <p className="mt-3 max-w-xl text-sm leading-relaxed text-muted-foreground sm:text-base">
            {t("home.ctaDescription")}
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
            <Button size="md" variant="primary" onClick={() => void navigate({ to: "/download" })}>
              {t("home.ctaPrimary")}
            </Button>
            <Button
              size="md"
              variant="secondary"
              onClick={() => void navigate({ to: AUTH_ROUTES.signUp })}
            >
              {t("home.ctaSecondary")}
            </Button>
          </div>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-xs text-muted-foreground">
            <span>{t("home.local")}</span>
            <span aria-hidden="true">·</span>
            <span>{t("home.keys")}</span>
            <span aria-hidden="true">·</span>
            <span>{t("home.approvals")}</span>
          </div>
        </div>
      </section>
    </div>
  );
}
