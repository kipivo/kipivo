import { Badge, Button, Input } from "@kipivo/ui/web";

import type { AuthFormState } from "./use-auth-form";

export function MagicLinkVerification({
  handleVerifyMagicLink,
  handleResendMagicLink,
  resendCooldown,
  magicPrefilled,
  tokenId,
  t,
  preview,
  magicPendingEmail,
  magicTokenInput,
  setMagicTokenInput,
  feedback,
  busy,
  submitting,
  changeMethod,
}: NonNullable<AuthFormState["verification"]>) {
  return (
    <form
      method="post"
      className="mt-5 space-y-3 rounded-panel border border-border bg-muted/35 p-4 text-xs"
      onSubmit={(event) => {
        event.preventDefault();
        void handleVerifyMagicLink();
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label htmlFor={tokenId} className="font-semibold">
          {t("auth.verify")}
        </label>
        {preview && <Badge tone="warning">{t("auth.preview")}</Badge>}
      </div>
      <p className="break-words leading-5 text-muted-foreground">
        {magicPrefilled && !magicPendingEmail
          ? t("auth.verifyPrefilled")
          : t.rich(
              "auth.verifyText",
              { strong: (children) => <strong>{children}</strong> },
              { email: magicPendingEmail || t("auth.emailLink") },
            )}
      </p>
      <Input
        id={tokenId}
        autoComplete="one-time-code"
        value={magicTokenInput}
        required
        disabled={busy}
        onChange={(event) => setMagicTokenInput(event.target.value)}
        placeholder={t("auth.placeholder")}
      />
      {feedback}
      <Button type="submit" className="w-full" loading={submitting} disabled={busy}>
        {submitting ? t("auth.busy") : t("auth.submit")}
      </Button>
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        {magicPendingEmail ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy || resendCooldown > 0}
            onClick={() => void handleResendMagicLink()}
          >
            {resendCooldown > 0
              ? t("auth.resendCooldown", { seconds: resendCooldown })
              : t("auth.resendLink")}
          </Button>
        ) : (
          <span />
        )}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={() => changeMethod("magic")}
        >
          {t("auth.resend")}
        </Button>
      </div>
    </form>
  );
}
