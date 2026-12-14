import { Alert, Badge, Button } from "@kipivo/ui/web";

import type { AuthFormState } from "./use-auth-form";

export function NativeConsent({
  t,
  surface,
  existingSession,
  approving,
  switching,
  missingPkce,
  handleOneClickApprove,
  handleSwitchAccount,
  feedback,
}: NonNullable<AuthFormState["consent"]>) {
  return (
    <div className="mx-auto flex max-w-xl flex-col gap-5 rounded-panel border border-border bg-card p-6 shadow-card">
      <div className="flex items-center justify-between">
        <Badge tone="success" dot>
          {t("auth.signedIn")}
        </Badge>
        <span className="text-xs text-muted-foreground">{t("auth.consent")}</span>
      </div>
      <div className="space-y-1.5">
        <h1 className="text-xl font-semibold text-foreground">
          {t("auth.authorize", { surface })}
        </h1>
        <p className="text-sm text-muted-foreground">
          {t.rich(
            "auth.signedInAs",
            { strong: (children) => <strong className="text-foreground">{children}</strong> },
            { email: existingSession.user.email, surface },
          )}
        </p>
      </div>
      {missingPkce && (
        <Alert tone="error" className="text-xs">
          {t("auth.missingPkce")}
        </Alert>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button
          variant="primary"
          loading={approving}
          disabled={approving || switching || missingPkce}
          onClick={() => void handleOneClickApprove()}
        >
          {approving ? t("consent.authorizing") : t("auth.continue", { surface })}
        </Button>
        <Button
          variant="ghost"
          loading={switching}
          disabled={approving || switching}
          onClick={() => void handleSwitchAccount()}
        >
          {switching ? t("auth.switching") : t("auth.switch")}
        </Button>
      </div>
      {feedback}
    </div>
  );
}
