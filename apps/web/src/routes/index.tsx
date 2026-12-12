import { useTranslations } from "@kipivo/i18n/web";
import { AUTH_ROUTES } from "@kipivo/auth";
import { FeatureBento, HeroSection } from "@kipivo/ui/web";
import { createFileRoute, useNavigate } from "@tanstack/react-router";

export const Route = createFileRoute("/")({
  component: LandingPage,
});

function LandingPage() {
  const t = useTranslations();
  const navigate = useNavigate();

  return (
    <div className="flex flex-col gap-12">
      <HeroSection
        badge={t("home.badge")}
        title={t("home.title")}
        description={t("home.description")}
        installCommand="curl -fsSL https://kipivo.com/install.sh | sh"
        primaryLabel={t("common.signUp")}
        secondaryLabel={t("common.signIn")}
        onPrimaryClick={() => void navigate({ to: AUTH_ROUTES.signUp })}
        onSecondaryClick={() => void navigate({ to: AUTH_ROUTES.signIn })}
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
    </div>
  );
}
